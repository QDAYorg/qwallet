// LI.FI (https://li.quest/v1): swaps on one EVM network, bridges between EVM networks, from EVM to Solana and from
// Solana to EVM networks (its Solana transaction is checked in lifiSolana.ts).
// Keyless works at a low rate; an optional API key (x-lifi-api-key) raises it. Nothing here signs: the quote is
// checked against what was asked (tokens, amount, addresses, the contract it calls, the calldata itself), then the
// apps simulate the transaction with analyzeEvm and checkSwapSimulation before the person sees the preview.
import { decodeAbiParameters, encodeFunctionData, erc20Abi, parseAbiParameters, toFunctionSelector, type Hex } from 'viem'
import { RpcError, getJson } from '../rpc'
import type { Flag } from '../sol/analyze'
import { formatUnits } from '../sol/tx'
import { checkSvmTx, type ReceiverCheck } from './lifiSolana'
import type { EvmAnalysis, EvmTx } from './ops'
import { LIFI_API, LIFI_DIAMOND, LIFI_NATIVE, LIFI_NON_EVM_RECEIVER, LIFI_SOL, LIFI_SOLANA, etaText, usdText } from './swapTokens'

export { LIFI_API, LIFI_DIAMOND, LIFI_NATIVE, LIFI_NON_EVM_RECEIVER, LIFI_SOL, LIFI_SOLANA, etaText, usdText } from './swapTokens'
/** Tokens that refuse approve(x) while an older non-zero allowance exists: the old one is set to 0 first. */
const RESET_FIRST = new Set(['1:0xdac17f958d2ee523a2206206994597c13d831ec7'])

export interface LifiToken {
  address: string
  chainId: number
  symbol: string
  decimals: number
  name?: string
  logoURI?: string
  priceUSD?: number
  /** LI.FI's token check (Hypernative) denies it: an impersonation or a dangerous contract */
  flagged?: boolean
}
export interface LifiFee {
  name: string
  amount: bigint
  token: LifiToken
  usd: number
  /** true: already taken out of the amounts; false: paid on top, in the source network's coin */
  included: boolean
}
export type LifiTx = { kind: 'evm'; chainId: number; from: string; to: `0x${string}`; value: bigint; data: Hex; gasLimit?: bigint } | { kind: 'svm'; data: string }
export interface SwapQuote {
  id: string
  transactionId?: `0x${string}`
  /** route key and its readable name: "across", "Across"; for a swap the exchange, for a bridge the bridge */
  tool: string
  toolName: string
  toolLogo?: string
  fromChainId: number
  toChainId: number
  fromToken: LifiToken
  toToken: LifiToken
  fromAmount: bigint
  toAmount: bigint
  toAmountMin: bigint
  slippage: number
  fromAddress: string
  toAddress: string
  approvalAddress?: string
  fees: LifiFee[]
  /** network fee of the source transaction, dollars */
  gasUsd: number
  /** route fees (bridge, relayer, LI.FI), dollars */
  feeUsd: number
  /** source-network coin paid on top of fromAmount (fees with included = false) */
  extraNative: bigint
  /** seconds until the money arrives, as LI.FI estimates it */
  durationSec: number
  fromUsd?: number
  toUsd?: number
  crossChain: boolean
  tx?: LifiTx
}

export interface SwapRequest {
  fromChain: number
  toChain: number
  /** LI.FI token addresses: 0x0000…0000 for an EVM network's coin, a mint (11111111111111111111111111111111 for SOL) on Solana */
  fromToken: string
  toToken: string
  fromAmount: bigint
  fromAddress: string
  toAddress: string
  /** 0.005 = 0.5% */
  slippage: number
}
export interface LifiConfig {
  apiKey?: string
}

const big = (v: unknown, what: string): bigint => {
  if (typeof v === 'string' && /^(0x[0-9a-fA-F]+|\d+)$/.test(v)) return BigInt(v)
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v)
  throw new Error(`LI.FI sent an invalid field: ${what}`)
}
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0)
const isEvmAddr = (a: unknown): a is `0x${string}` => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a)
/** Same address: 0x addresses ignore case (checksums), Solana base58 is compared exactly. */
export const sameAddr = (a?: string, b?: string) => !!a && !!b && (a.startsWith('0x') && b.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b)
const isNative = (t: string) => t === LIFI_NATIVE || t === LIFI_SOL

function token(t: any, what: string): LifiToken {
  if (!t || typeof t.address !== 'string' || !Number.isInteger(t.decimals) || t.decimals < 0 || t.decimals > 36 || !Number.isSafeInteger(t.chainId)) throw new Error(`LI.FI sent an invalid token (${what})`)
  const symbol = String(t.symbol || '').replace(/[^\p{L}\p{N}.\-_$₮ ]/gu, '').trim().slice(0, 16) || '?'
  return { address: t.address, chainId: t.chainId, symbol, decimals: t.decimals, name: typeof t.name === 'string' ? t.name.slice(0, 40) : undefined, logoURI: typeof t.logoURI === 'string' && /^https:\/\//.test(t.logoURI) ? t.logoURI : undefined, priceUSD: t.priceUSD !== undefined ? num(t.priceUSD) : undefined, flagged: t.verificationStatus === 'flagged' || undefined }
}

/** Bridge names as their projects write them, where LI.FI's own label differs. */
const TOOL_NAMES: Record<string, string> = { near: 'NEAR Intents' }

/** A /quote answer as the wallet uses it; anything missing or malformed throws, nothing is guessed. */
export function parseQuote(r: any): SwapQuote {
  if (!r || typeof r !== 'object' || !r.action || !r.estimate) throw new Error('LI.FI sent an incomplete quote')
  const a = r.action
  const e = r.estimate
  const fromToken = token(a.fromToken, 'you pay')
  const toToken = token(a.toToken, 'you get')
  const fees: LifiFee[] = (Array.isArray(e.feeCosts) ? e.feeCosts : []).map((f: any) => ({ name: String(f?.name || 'Fee').slice(0, 60), amount: big(f?.amount ?? '0', 'feeCosts.amount'), token: token(f?.token, 'fee'), usd: num(f?.amountUSD), included: f?.included !== false }))
  const gasUsd = (Array.isArray(e.gasCosts) ? e.gasCosts : []).reduce((n: number, g: any) => n + num(g?.amountUSD), 0)
  const fromChainId = Number(a.fromChainId)
  const extraNative = fees.filter((f) => !f.included && f.token.chainId === fromChainId && isNative(f.token.address)).reduce((n, f) => n + f.amount, 0n)
  let tx: LifiTx | undefined
  const t = r.transactionRequest
  if (t && typeof t.data === 'string') {
    if (t.to !== undefined) {
      if (!isEvmAddr(t.to) || !/^0x[0-9a-fA-F]*$/.test(t.data)) throw new Error('LI.FI sent an invalid transaction')
      tx = { kind: 'evm', chainId: Number(t.chainId), from: String(t.from || ''), to: t.to, value: big(t.value ?? '0x0', 'value'), data: t.data as Hex, gasLimit: t.gasLimit ? big(t.gasLimit, 'gasLimit') : undefined }
    } else tx = { kind: 'svm', data: t.data }
  }
  const toAmount = big(e.toAmount, 'toAmount')
  const toAmountMin = big(e.toAmountMin, 'toAmountMin')
  const toChainId = Number(a.toChainId)
  return {
    id: String(r.id || ''),
    transactionId: typeof r.transactionId === 'string' && /^0x[0-9a-fA-F]{64}$/.test(r.transactionId) ? (r.transactionId as `0x${string}`) : undefined,
    tool: String(r.tool || e.tool || ''),
    toolName: (TOOL_NAMES[String(r.tool)] || String(r.toolDetails?.name || r.tool || 'LI.FI')).slice(0, 40),
    toolLogo: typeof r.toolDetails?.logoURI === 'string' && /^https:\/\//.test(r.toolDetails.logoURI) ? r.toolDetails.logoURI : undefined,
    fromChainId,
    toChainId,
    fromToken,
    toToken,
    fromAmount: big(a.fromAmount ?? e.fromAmount, 'fromAmount'),
    toAmount,
    toAmountMin,
    slippage: num(a.slippage),
    fromAddress: String(a.fromAddress || ''),
    toAddress: String(a.toAddress || ''),
    approvalAddress: typeof e.approvalAddress === 'string' ? e.approvalAddress : undefined,
    fees,
    gasUsd,
    feeUsd: fees.reduce((n, f) => n + f.usd, 0),
    extraNative,
    durationSec: Math.max(0, num(e.executionDuration)),
    fromUsd: e.fromAmountUSD !== undefined ? num(e.fromAmountUSD) : undefined,
    toUsd: e.toAmountUSD !== undefined ? num(e.toAmountUSD) : undefined,
    crossChain: fromChainId !== toChainId,
    tx
  }
}

const headers = (c?: LifiConfig): Record<string, string> => (c?.apiKey ? { 'x-lifi-api-key': c.apiKey } : {})
/** What the swap says about a token LI.FI cannot trade (unknown to it, or refused). */
export const NO_ROUTE_TOKEN = 'No route for this token: LI.FI does not know it or does not trade it'
/** LI.FI's own words for a refusal ("No available quotes…"), in Russian where it matters. */
function lifiError(e: unknown): Error {
  if (!(e instanceof RpcError)) return e instanceof Error ? e : new Error(String(e))
  let body: any
  try {
    body = JSON.parse(String(e.message).replace(/^HTTP \d+: /, ''))
  } catch {
    body = undefined
  }
  const msg = String(body?.message || e.message)
  // a token LI.FI does not know or refuses ("Token 1-0x… is invalid or in deny list", code 1011 / 1003)
  if ((body?.code === 1011 || body?.code === 1003) && /token/i.test(msg)) return new Error(NO_ROUTE_TOKEN)
  if (e.code === 404 || body?.code === 1002 || /no available quotes|no route/i.test(msg)) return new Error('LI.FI found no route for this swap. Try another amount or token')
  if (e.code === 429) return new Error('LI.FI is limiting requests: try again in a minute')
  return new Error('LI.FI: ' + msg.slice(0, 160))
}

export async function lifiQuote(q: SwapRequest, cfg?: LifiConfig & { denyBridges?: string[] }): Promise<SwapQuote> {
  if (q.fromAmount <= 0n) throw new Error('The amount must be greater than zero')
  const p = new URLSearchParams({ fromChain: String(q.fromChain), toChain: String(q.toChain), fromToken: q.fromToken, toToken: q.toToken, fromAmount: q.fromAmount.toString(), fromAddress: q.fromAddress, toAddress: q.toAddress, slippage: String(q.slippage) })
  // a call on the receiving network cannot be checked from here (checkSwapQuote blocks it): ask for routes without one
  p.set('allowDestinationCall', 'false')
  if (cfg?.denyBridges?.length) p.set('denyBridges', cfg.denyBridges.join(','))
  try {
    return parseQuote(await getJson(`${LIFI_API}/quote?${p}`, { headers: headers(cfg), retries: 1, timeoutMs: 25000 }))
  } catch (e) {
    throw lifiError(e)
  }
}

/**
 * A quote and its checks. Some bridges to Solana (Relay, for one) keep the receiver off the transaction, so it
 * cannot be checked and the quote is blocked: then the same request is asked again without that bridge (twice at
 * most). Any other problem is returned as it is.
 */
export async function lifiCheckedQuote(want: SwapRequest, cfg?: LifiConfig): Promise<{ quote: SwapQuote; flags: Flag[] }> {
  const deny: string[] = []
  for (;;) {
    const quote = await lifiQuote(want, { ...cfg, denyBridges: deny })
    const flags = checkSwapQuote(quote, want)
    const unverifiable = want.toChain === LIFI_SOLANA && flags.length === 1 && flags[0].code === 'lifi-receiver' && !!quote.tool && !deny.includes(quote.tool)
    // from Solana, a bridge whose own program is not on the reviewed list (Mayan, for one, on most routes to Base):
    // the same request without it usually finds Relay or NEAR Intents, which are checked
    const blocks = flags.filter((f) => f.level === 'block')
    const unlisted = want.fromChain === LIFI_SOLANA && blocks.length > 0 && blocks.every((f) => f.code === 'lifi-program') && !!quote.tool && !deny.includes(quote.tool)
    if ((!unverifiable && !unlisted) || deny.length >= 2) return { quote, flags }
    deny.push(quote.tool)
  }
}

/* ---------------- checks before anything is signed ---------------- */
const SWAP_TUPLE = '(address,address,address,address,uint256,bytes,bool)'
/** GenericSwapFacet / GenericSwapFacetV3: (bytes32 transactionId, string integrator, string referrer, address receiver, uint256 minAmountOut, SwapData…) */
const SWAP_SELECTORS = new Set<string>(
  ['swapTokensGeneric', 'swapTokensMultipleV3ERC20ToERC20', 'swapTokensMultipleV3ERC20ToNative', 'swapTokensMultipleV3NativeToERC20'].map((n) => toFunctionSelector(`function ${n}(bytes32,string,string,address,uint256,${SWAP_TUPLE}[])`)).concat(['swapTokensSingleV3ERC20ToERC20', 'swapTokensSingleV3ERC20ToNative', 'swapTokensSingleV3NativeToERC20'].map((n) => toFunctionSelector(`function ${n}(bytes32,string,string,address,uint256,${SWAP_TUPLE})`)))
)
const SWAP_HEAD = parseAbiParameters('bytes32, string, string, address, uint256')
const BRIDGE_DATA = parseAbiParameters('(bytes32 transactionId, string bridge, string integrator, address referrer, address sendingAssetId, address receiver, uint256 minAmount, uint256 destinationChainId, bool hasSourceSwaps, bool hasDestinationCall)')

export type LifiCall = { kind: 'swap'; transactionId: string; receiver: string; minAmountOut: bigint } | { kind: 'bridge'; transactionId: string; bridge: string; receiver: string; sendingAssetId: string; minAmount: bigint; destinationChainId: bigint; hasDestinationCall: boolean }
/** What a LI.FI Diamond call says about where the money goes: a swap's receiver, or a bridge's BridgeData. */
export function decodeLifiCall(data: Hex): LifiCall | null {
  if (!data || data.length < 10) return null
  const args = ('0x' + data.slice(10)) as Hex
  try {
    if (SWAP_SELECTORS.has(data.slice(0, 10).toLowerCase())) {
      const [transactionId, , , receiver, minAmountOut] = decodeAbiParameters(SWAP_HEAD, args)
      return { kind: 'swap', transactionId, receiver, minAmountOut }
    }
    // every bridge facet takes BridgeData first (startBridgeTokensVia…, swapAndStartBridgeTokensVia…)
    const [b] = decodeAbiParameters(BRIDGE_DATA, args)
    return { kind: 'bridge', transactionId: b.transactionId, bridge: b.bridge, receiver: b.receiver, sendingAssetId: b.sendingAssetId, minAmount: b.minAmount, destinationChainId: b.destinationChainId, hasDestinationCall: b.hasDestinationCall }
  } catch {
    return null
  }
}

/** A Solana address as the 32-byte word it is in EVM calldata. */
function solWord(addr: string): string | null {
  const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let n = 0n
  for (const ch of addr) {
    const i = ALPHA.indexOf(ch)
    if (i < 0) return null
    n = n * 58n + BigInt(i)
  }
  const hex = n.toString(16)
  return hex.length > 64 ? null : hex.padStart(64, '0')
}

/**
 * Everything in the quote that must match the request and the pinned contract. Any mismatch is a block: the
 * transaction would not do what the person asked for. Same-network swaps must name the wallet as the receiver
 * and keep the minimum; bridges must name the wallet (or, to Solana, carry its address) and the asked network,
 * with no call on the other side.
 */
export function checkSwapQuote(q: SwapQuote, want: SwapRequest): Flag[] {
  const flags: Flag[] = []
  const block = (code: string, message: string) => flags.push({ level: 'block', code: 'lifi-' + code, message })
  if (q.fromChainId !== want.fromChain || q.toChainId !== want.toChain) block('chain', 'LI.FI answered for different networks than the ones you chose')
  if (!sameAddr(q.fromToken.address, want.fromToken)) block('from-token', `LI.FI wants you to pay a different token (${q.fromToken.symbol})`)
  if (!sameAddr(q.toToken.address, want.toToken)) block('to-token', `LI.FI offers a different token to receive (${q.toToken.symbol})`)
  if (q.fromAmount !== want.fromAmount) block('amount', 'The amount in the quote does not match the one you entered')
  if (!sameAddr(q.fromAddress, want.fromAddress)) block('from', 'The quote was built for another wallet')
  if (!sameAddr(q.toAddress, want.toAddress)) block('to', 'The recipient in the quote is not this wallet')
  if (q.slippage > want.slippage + 1e-9) block('slippage', `The slippage in the quote (${(q.slippage * 100).toFixed(2)}%) is higher than you chose`)
  if (q.toAmountMin <= 0n || q.toAmountMin > q.toAmount) block('min', 'The quote has an invalid minimum to receive')
  const tx = q.tx
  if (!tx) {
    block('no-tx', 'LI.FI did not send a transaction')
    return flags
  }
  if (tx.kind !== 'evm') {
    flags.push(...checkSvmTx(q, want))
    return flags
  }
  if (want.fromChain === LIFI_SOLANA) {
    block('svm', 'LI.FI sent an EVM transaction for a swap from Solana')
    return flags
  }
  const diamond = LIFI_DIAMOND[want.fromChain]
  if (!diamond) {
    block('network', 'Swaps through LI.FI are not supported on this network')
    return flags
  }
  if (tx.chainId !== want.fromChain) block('tx-chain', 'The transaction is for another network')
  if (!sameAddr(tx.from, want.fromAddress)) block('tx-from', 'The transaction is from another address')
  if (!sameAddr(tx.to, diamond)) block('contract', `The transaction does not go to the LI.FI contract (${tx.to.slice(0, 6)}…${tx.to.slice(-4)} instead of ${diamond.slice(0, 6)}…${diamond.slice(-4)})`)
  if (!isNative(want.fromToken) && !sameAddr(q.approvalAddress, diamond)) block('spender', 'LI.FI asks for an approval for a contract that is not its own')
  const value = (isNative(want.fromToken) ? q.fromAmount : 0n) + q.extraNative
  if (tx.value !== value) block('value', `The transaction sends ${formatUnits(tx.value, 18)} of the network coin instead of ${formatUnits(value, 18)}`)
  const call = decodeLifiCall(tx.data)
  if (!call) {
    block('calldata', 'Could not read the LI.FI transaction data: blind signing is not allowed')
    return flags
  }
  if (!q.transactionId || call.transactionId.toLowerCase() !== q.transactionId.toLowerCase()) block('calldata', 'The transaction data does not match the quote')
  if (!q.crossChain) {
    if (call.kind !== 'swap') block('kind', 'Instead of a swap on this network, the transaction sends funds through a bridge')
    else {
      if (!sameAddr(call.receiver, want.toAddress)) block('receiver', `The swap would send tokens to someone else's address ${call.receiver.slice(0, 6)}…${call.receiver.slice(-4)}`)
      if (call.minAmountOut < q.toAmountMin) block('min-out', 'The minimum in the transaction is lower than in the quote')
    }
  } else if (call.kind !== 'bridge') block('kind', 'The transaction does not send funds to the chosen network')
  else {
    if (call.destinationChainId !== BigInt(want.toChain)) block('dest-chain', 'The bridge would send funds to another network')
    if (call.hasDestinationCall) block('dest-call', 'The bridge would also run someone else\'s operation with your funds on the other network')
    if (want.toChain === LIFI_SOLANA) {
      const w = solWord(want.toAddress)
      const words: string[] = tx.data.slice(10).toLowerCase().match(/.{64}/g) || []
      if (!sameAddr(call.receiver, LIFI_NON_EVM_RECEIVER) || !w || !words.includes(w)) block('receiver', 'The transaction does not have your Solana address as the recipient')
    } else if (!sameAddr(call.receiver, want.toAddress)) block('receiver', `The bridge would send funds to someone else's address ${call.receiver.slice(0, 6)}…${call.receiver.slice(-4)}`)
  }
  return flags
}

/**
 * The simulation must agree with the quote: only the token being swapped leaves the wallet (and no more than
 * quoted), and a swap on the same network brings at least the minimum. A mismatch is a block.
 */
export function checkSwapSimulation(q: SwapQuote, an: Pick<EvmAnalysis, 'changes' | 'error'>, o: { elsewhere?: boolean } = {}): Flag[] {
  if (an.error) return [] // analyzeEvm has already blocked it
  const flags: Flag[] = []
  const key = (t: string) => (t === LIFI_NATIVE ? 'native' : t.toLowerCase())
  const give = key(q.fromToken.address)
  const get = key(q.toToken.address)
  const out = q.fromAmount + (give === 'native' ? q.extraNative : 0n)
  let left = 0n
  for (const c of an.changes) {
    const k = c.token === 'native' ? 'native' : c.token.toLowerCase()
    if (c.delta >= 0n) continue
    if (k === give) left += -c.delta
    else if (k === 'native' && q.extraNative > 0n && -c.delta <= q.extraNative) continue
    else flags.push({ level: 'block', code: 'lifi-sim-extra', message: `Simulation: besides ${q.fromToken.symbol}, another ${formatUnits(-c.delta, c.decimals)} ${c.symbol} leaves the wallet` })
  }
  // two units of slack: rebasing tokens (stETH and the like) move a wei or two more or less than asked
  if (left > out + 2n) flags.push({ level: 'block', code: 'lifi-sim-more', message: `Simulation: ${formatUnits(left, q.fromToken.decimals)} ${q.fromToken.symbol} leaves the wallet, but the quote says ${formatUnits(out, q.fromToken.decimals)}` })
  if (left === 0n) flags.push({ level: 'block', code: 'lifi-sim-none', message: 'The simulation does not show the tokens leaving: blind signing is not allowed' })
  if (!q.crossChain && !o.elsewhere) {
    const got = an.changes.filter((c) => (c.token === 'native' ? 'native' : c.token.toLowerCase()) === get && c.delta > 0n).reduce((n, c) => n + c.delta, 0n)
    if (got < q.toAmountMin) flags.push({ level: 'block', code: 'lifi-sim-less', message: `Simulation: ${formatUnits(got, q.toToken.decimals)} ${q.toToken.symbol} arrives, below the minimum of ${formatUnits(q.toAmountMin, q.toToken.decimals)}` })
  }
  return flags
}

/* ---------------- approval: exactly the amount, as its own step ---------------- */
/**
 * The approval the swap needs, or null when the current allowance already covers it. Always the exact amount for
 * the pinned LI.FI contract, never unlimited. A token that refuses to change a non-zero allowance (USDT on
 * Ethereum) first gets approve(0): one step at a time, the allowance is read again before the next.
 * The wallet builds this transaction itself, so its effect is known (no coin moves; the right is read from the
 * calldata by analyzeEvm): like the wallet's own transfers, it carries `expect` and is checked with eth_call where
 * the node cannot simulate.
 */
export function approvalStep(chainId: number, owner: `0x${string}`, token: `0x${string}`, amount: bigint, current: bigint): { tx: EvmTx; reset: boolean; spender: `0x${string}`; amount: bigint } | null {
  const spender = LIFI_DIAMOND[chainId]
  if (!spender) throw new Error('Swaps through LI.FI are not supported on this network')
  if (current >= amount) return null
  const reset = current > 0n && RESET_FIRST.has(`${chainId}:${token.toLowerCase()}`)
  const value = reset ? 0n : amount
  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, value] })
  return { tx: { chainId, from: owner, to: token, value: 0n, data, expect: [] }, reset, spender, amount: value }
}

/* ---------------- what the person sees ---------------- */
/**
 * Rows for the preview: what arrives on the other network (a same-network swap shows it in the simulated changes),
 * the minimum, slippage, route and time, the route's own fees (the network fee has its own row) and the contract.
 */
export function quoteDetails(q: SwapQuote, toNetwork: string, receiver?: ReceiverCheck, who = 'this wallet'): { label: string; value: string }[] {
  const amt = (v: bigint) => `${trimUnits(formatUnits(v, q.toToken.decimals))} ${q.toToken.symbol}`
  const rows: { label: string; value: string }[] = []
  const svm = q.tx?.kind === 'svm'
  // from Solana nothing on the other network can be simulated: what arrives there is the bridge's promise
  if (q.crossChain) rows.push({ label: `You get on ${toNetwork}`, value: '≈ ' + amt(q.toAmount) + (svm ? ', as promised by the bridge' : '') })
  rows.push({ label: 'Minimum', value: amt(q.toAmountMin) }, { label: 'Slippage', value: `${+(q.slippage * 100).toFixed(2)}%` })
  rows.push(q.crossChain ? { label: 'Bridge', value: `${q.toolName}, ${etaText(q.durationSec, true)}` } : { label: 'Route', value: `${q.toolName} via LI.FI` })
  if (svm) rows.push({ label: 'Recipient', value: `${who} ${q.toAddress.slice(0, 6)}…${q.toAddress.slice(-4)}, ${receiver === 'order' ? 'set in the order' : receiver === 'bridge' ? 'confirmed by the bridge' : 'as stated by the bridge'}` })
  if (q.feeUsd) rows.push({ label: 'Route fee', value: usdText(q.feeUsd) })
  if (q.tx?.kind === 'evm') rows.push({ label: 'Contract', value: `LI.FI ${q.tx.to}` })
  return rows
}
const trimUnits = (ui: string) => (ui.includes('.') ? ui.replace(/(\.\d{0,6})\d*$/, '$1').replace(/0+$/, '').replace(/\.$/, '') : ui)

/* ---------------- status of a bridge transfer ---------------- */
export interface BridgeStatus {
  state: 'pending' | 'done' | 'partial' | 'refunded' | 'failed'
  message?: string
  /** the receiving transaction, once the bridge has sent it */
  receiving?: { hash: string; link?: string; chainId?: number; amount?: bigint; symbol?: string }
  explorer?: string
}
const safeLink = (u: unknown) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : undefined)
export function parseStatus(r: any): BridgeStatus {
  const st = String(r?.status || '')
  const sub = String(r?.substatus || '')
  const rec = r?.receiving
  const receiving = rec && typeof rec.txHash === 'string' && /^(0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{64,90})$/.test(rec.txHash) ? { hash: rec.txHash, link: safeLink(rec.txLink), chainId: Number(rec.chainId) || undefined, amount: typeof rec.amount === 'string' && /^\d+$/.test(rec.amount) ? BigInt(rec.amount) : undefined, symbol: typeof rec.token?.symbol === 'string' ? rec.token.symbol.slice(0, 16) : undefined } : undefined
  const base = { receiving, explorer: safeLink(r?.lifiExplorerLink), message: typeof r?.substatusMessage === 'string' ? r.substatusMessage.slice(0, 200) : undefined }
  if (st === 'DONE') return { ...base, state: sub === 'REFUNDED' ? 'refunded' : sub === 'PARTIAL' ? 'partial' : 'done' }
  if (st === 'FAILED' || st === 'INVALID') return { ...base, state: 'failed' }
  return { ...base, state: 'pending' }
}
/** Where a bridge transfer is. A hash LI.FI has not indexed yet (HTTP 404) is still on the way. */
export async function lifiStatus(a: { txHash: string; fromChain: number; toChain: number; bridge?: string }, cfg?: LifiConfig): Promise<BridgeStatus> {
  const p = new URLSearchParams({ txHash: a.txHash, fromChain: String(a.fromChain), toChain: String(a.toChain) })
  if (a.bridge) p.set('bridge', a.bridge)
  try {
    return parseStatus(await getJson(`${LIFI_API}/status?${p}`, { headers: headers(cfg), retries: 1 }))
  } catch (e) {
    if (e instanceof RpcError && e.code === 404) return { state: 'pending' }
    throw e
  }
}

/** One token by ticker or address on a network (for the search in the token list). */
export async function lifiToken(chainId: number, query: string, cfg?: LifiConfig): Promise<LifiToken | null> {
  try {
    return token(await getJson(`${LIFI_API}/token?chain=${chainId}&token=${encodeURIComponent(query.trim())}`, { headers: headers(cfg), retries: 1 }), 'search')
  } catch {
    return null
  }
}
