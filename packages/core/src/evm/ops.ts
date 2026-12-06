// EVM: balances, building and simulating transactions (eth_simulateV1 via viem simulateCalls),
// reading what a website asks to sign, signing with the wallet key and sending.
import { BaseError, HttpRequestError, TimeoutError, createPublicClient, decodeFunctionData, erc20Abi, fallback, formatUnits, hexToBigInt, http, isHex, keccak256, parseAbi, serializeTransaction, toEventSelector, type Hex, type PublicClient, type TransactionSerializable } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { toHex } from '../bytes'
import type { Flag } from '../sol/analyze'
import { parseUnits } from '../sol/tx'
import { evmChain, type EvmChain } from './chains'
import { spenderLabel } from './spenders'

const clients = new Map<number, PublicClient>()
export function client(chainId: number, rpcs?: string[]): PublicClient {
  const c = evmChain(chainId)
  if (!c && !rpcs) throw new Error('Unknown network ' + chainId)
  // passing rpcs registers them for this chain (tests, custom endpoints)
  if (!rpcs && clients.has(chainId)) return clients.get(chainId)!
  const cl = createPublicClient({ transport: fallback((rpcs || c!.rpcs).map((u) => http(u, { timeout: 20000, retryCount: 1 })), { rank: false }) }) as PublicClient
  clients.set(chainId, cl)
  return cl
}

export interface EvmBalance {
  chainId: number
  token: `0x${string}` | 'native'
  symbol: string
  decimals: number
  amount: bigint
}

/** Multicall3: the same address on nearly every EVM chain. The clients have no viem chain object, so pass it. */
export const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11' as const

export async function evmBalances(chain: EvmChain, owner: `0x${string}`): Promise<EvmBalance[]> {
  const c = client(chain.id)
  const [native, tokens] = await Promise.all([c.getBalance({ address: owner }), tokenBalances(chain, owner)])
  const out: EvmBalance[] = [{ chainId: chain.id, token: 'native', symbol: chain.native, decimals: 18, amount: native }]
  tokens.forEach((amount, i) => amount > 0n && out.push({ chainId: chain.id, token: chain.tokens[i].address, symbol: chain.tokens[i].symbol, decimals: chain.tokens[i].decimals, amount }))
  return out
}
/** balanceOf for the chain's known tokens: one multicall, or one call each where Multicall3 is missing. */
async function tokenBalances(chain: EvmChain, owner: `0x${string}`): Promise<bigint[]> {
  if (!chain.tokens.length) return []
  const c = client(chain.id)
  const calls = chain.tokens.map((t) => ({ address: t.address, abi: erc20Abi, functionName: 'balanceOf' as const, args: [owner] as const }))
  try {
    const res = await c.multicall({ contracts: calls, allowFailure: true, multicallAddress: MULTICALL3 })
    return res.map((r) => (r.status === 'success' ? (r.result as bigint) : 0n))
  } catch {
    return Promise.all(calls.map((call) => c.readContract(call).then((v) => v as bigint, () => 0n)))
  }
}

export interface EvmTx {
  chainId: number
  from: `0x${string}`
  to: `0x${string}`
  value: bigint
  data: Hex
  /** set by transferTx: the wallet built this transfer itself, so its effect is known without a simulation */
  expect?: EvmChange[]
}

export function transferTx(chainId: number, from: `0x${string}`, to: `0x${string}`, token: `0x${string}` | 'native', amount: string, decimals: number): EvmTx {
  // more decimals than the token has are refused, never rounded (1.0000005 USDC is not 1.000001)
  const raw = parseUnits(amount, decimals)
  if (raw <= 0n) throw new Error('The amount must be greater than zero')
  const ch = evmChain(chainId)
  const symbol = token === 'native' ? ch?.native || 'ETH' : ch?.tokens.find((t) => t.address.toLowerCase() === token.toLowerCase())?.symbol || '?'
  const expect: EvmChange[] = [{ token, symbol, decimals, delta: -raw }]
  if (token === 'native') return { chainId, from, to, value: raw, data: '0x', expect }
  const data = ('0xa9059cbb' + to.slice(2).toLowerCase().padStart(64, '0') + raw.toString(16).padStart(64, '0')) as Hex
  return { chainId, from, to: token, value: 0n, data, expect }
}

/* ---------------- spending rights: approve, Permit2, permits, marketplace orders ---------------- */
const APPROVE_ABI = parseAbi(['function approve(address spender, uint256 amount)', 'function setApprovalForAll(address operator, bool approved)', 'function increaseAllowance(address spender, uint256 added)'])
/** Permit2's own on-chain functions (selectors 0x87517c45, 0xcc53287f, 0x65d9723c, 0x3ff9dcb1). */
const PERMIT2_ABI = parseAbi([
  'function approve(address token, address spender, uint160 amount, uint48 expiration)',
  'function lockdown((address token, address spender)[] approvals)',
  'function invalidateNonces(address token, address spender, uint48 newNonce)',
  'function invalidateUnorderedNonces(uint256 wordPos, uint256 mask)'
])
export const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3'
const MAX_ISH = 2n ** 128n
/** An allowance above this many whole tokens is as good as unlimited. */
export const APPROVAL_CAP_TOKENS = 10n ** 12n
const TOPIC_APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925'
const TOPIC_APPROVAL_FOR_ALL = '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31'
const TOPIC_PERMIT2_APPROVAL = toEventSelector('Approval(address,address,address,uint160,uint48)')
const TOPIC_PERMIT2_PERMIT = toEventSelector('Permit(address,address,address,uint160,uint48,uint48)')

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
const topicAddr = (t?: string) => ('0x' + (t || '').slice(-40)) as `0x${string}`
const isAddr = (a: unknown): a is `0x${string}` => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a)
const big = (v: unknown): bigint | undefined => {
  try {
    return typeof v === 'bigint' ? v : typeof v === 'number' && Number.isSafeInteger(v) ? BigInt(v) : typeof v === 'string' && /^(0x[0-9a-fA-F]+|\d+)$/.test(v) ? BigInt(v) : undefined
  } catch {
    return undefined
  }
}
/** A unix time for the window: date and time in UTC, or "no expiry" for the far future. */
export function evmWhen(sec: bigint | number | undefined): string {
  const s = big(sec as any)
  if (s === undefined) return '?'
  if (s === 0n) return 'expires immediately'
  if (s > 4_102_444_800n) return 'no expiry' // after 2100
  return new Date(Number(s) * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
}

export interface TokenInfo {
  symbol?: string
  decimals?: number
  /** the wallet's balance; undefined when the token did not answer */
  balance?: bigint
}
/** Symbol, decimals and the wallet's balance of a token, from the chain's list or the token itself. */
export async function tokenInfo(chainId: number, token: `0x${string}`, owner: `0x${string}`): Promise<TokenInfo> {
  const known = evmChain(chainId)?.tokens.find((t) => t.address.toLowerCase() === token.toLowerCase())
  const c = client(chainId)
  const read = <T>(functionName: 'decimals' | 'symbol' | 'balanceOf', args?: readonly unknown[]) => c.readContract({ address: token, abi: erc20Abi, functionName, args } as any).then((v) => v as T, () => undefined)
  const [decimals, symbol, balance] = await Promise.all([known ? known.decimals : read<number>('decimals'), known ? known.symbol : read<string>('symbol'), read<bigint>('balanceOf', [owner])])
  // the token answers these itself: decimals outside 0..36 (10^1e9 would hang the wallet) and odd symbols are not used
  const d = Number(decimals)
  const sym = typeof symbol === 'string' ? symbol.replace(/[^\p{L}\p{N}.\-_$ ]/gu, '').trim().slice(0, 16) : ''
  return { decimals: decimals !== undefined && Number.isInteger(d) && d >= 0 && d <= 36 ? d : undefined, symbol: sym || undefined, balance: typeof balance === 'bigint' && balance >= 0n ? balance : undefined }
}
const amountText = (amount: bigint, t: TokenInfo) => (t.decimals !== undefined ? `${formatUnits(amount, t.decimals)} ${t.symbol || 'tokens'}` : `${amount} (token base units)`)

/** One spending right a transaction or a signature hands over. */
export interface EvmApproval {
  kind: 'approve' | 'permit2' | 'permit' | 'nft' | 'order'
  token: `0x${string}`
  spender: `0x${string}`
  /** "up to 100 USDC", "unlimited", "NFT #12" */
  amount: string
  unlimited: boolean
  expires?: string
}

/**
 * The verdict on an allowance of `amount` base units of `token` for `spender`: anything at or above 2^128, above the
 * wallet's balance, or above APPROVAL_CAP_TOKENS whole tokens counts as unlimited and is blocked; a smaller one is a
 * warning with the amount in token units; zero is a revoke.
 */
export async function approvalVerdict(chainId: number, owner: `0x${string}`, token: `0x${string}`, spender: `0x${string}`, amount: bigint, kind: EvmApproval['kind'], expires?: string): Promise<{ flag: Flag; approval?: EvmApproval }> {
  const what = kind === 'permit2' ? 'Permit2 approval' : kind === 'permit' ? 'Permit signature' : 'Approval'
  const until = expires ? `, expires: ${expires}` : ''
  // a well-known contract by its name next to the address ("Uniswap Permit2 (0x0000…8BA3)"); the verdict is the same
  const label = spenderLabel(chainId, spender)
  const who = label ? `${label} (${short(spender)})` : short(spender)
  if (amount === 0n) return { flag: { level: 'info', code: 'revoke', message: `Revokes the approval for ${who}` } }
  const t = await tokenInfo(chainId, token, owner)
  const sym = t.symbol || short(token)
  const unlimited = (reason: string) => ({
    flag: { level: 'block' as const, code: 'unlimited-approve', message: `${what} without a limit: ${who} could take all your ${sym}${reason}. This is how wallets get drained` },
    approval: { kind, token, spender, amount: 'unlimited', unlimited: true, expires }
  })
  if (amount >= MAX_ISH) return unlimited('')
  if (t.decimals !== undefined) {
    if (amount > APPROVAL_CAP_TOKENS * 10n ** BigInt(t.decimals)) return unlimited(` (${amountText(amount, t)})`)
    if (t.balance === undefined) return unlimited(' (could not check the token balance)')
    if (amount > t.balance) return unlimited(` (${amountText(amount, t)} with a balance of ${amountText(t.balance, t)})`)
    return { flag: { level: 'warn', code: 'approve', message: `${what}: ${who} can spend up to ${amountText(amount, t)}${until}` }, approval: { kind, token, spender, amount: 'up to ' + amountText(amount, t), unlimited: false, expires } }
  }
  // no decimals(): an NFT (ERC-721 approve(to, tokenId)) or a token that does not say
  return { flag: { level: 'warn', code: 'approve', message: `${what}: ${who} can take token ${short(token)} #${amount}${until}` }, approval: { kind: 'nft', token, spender, amount: `#${amount}`, unlimited: false, expires } }
}

export interface EvmChange {
  token: `0x${string}` | 'native'
  symbol: string
  decimals: number
  delta: bigint
}
export interface EvmAnalysis {
  error?: string
  changes: EvmChange[]
  gas: bigint
  feeWei: bigint
  maxFeePerGas: bigint
  maxPriorityFeePerGas: bigint
  flags: Flag[]
  /** spending rights the transaction hands over (approve, Permit2, events seen in the simulation) */
  approvals: EvmApproval[]
}

/** Spending rights in the calldata itself, before any simulation can hide them. */
async function calldataRights(tx: EvmTx, flags: Flag[], approvals: EvmApproval[]) {
  if (!tx.data || tx.data.length < 10) return
  const add = (r: { flag: Flag; approval?: EvmApproval }) => (flags.push(r.flag), r.approval && approvals.push(r.approval))
  try {
    const d = decodeFunctionData({ abi: APPROVE_ABI, data: tx.data })
    if (d.functionName === 'setApprovalForAll') {
      if (d.args[1]) {
        flags.push({ level: 'block', code: 'approval-for-all', message: `The site asks for control of all your tokens in this collection (setApprovalForAll) for ${short(String(d.args[0]))}` })
        approvals.push({ kind: 'nft', token: tx.to, spender: d.args[0] as `0x${string}`, amount: 'all tokens in the collection', unlimited: true })
      } else flags.push({ level: 'info', code: 'revoke', message: `Revokes collection access for ${short(String(d.args[0]))}` })
      return
    }
    add(await approvalVerdict(tx.chainId, tx.from, tx.to, d.args[0] as `0x${string}`, d.args[1] as bigint, 'approve'))
    return
  } catch {
    /* not an ERC-20 / ERC-721 approval */
  }
  try {
    const d = decodeFunctionData({ abi: PERMIT2_ABI, data: tx.data })
    const where = tx.to.toLowerCase() === PERMIT2.toLowerCase() ? '' : ` (contract ${short(tx.to)}, not the canonical Permit2)`
    if (d.functionName === 'approve') {
      const [token, spender, amount, expiration] = d.args as unknown as [`0x${string}`, `0x${string}`, bigint, number]
      const r = await approvalVerdict(tx.chainId, tx.from, token, spender, amount, 'permit2', evmWhen(expiration))
      if (where) r.flag.message += where
      add(r)
    } else if (d.functionName === 'lockdown') flags.push({ level: 'info', code: 'revoke', message: `Revokes Permit2 approvals (${(d.args[0] as unknown[]).length})${where}` })
    else flags.push({ level: 'info', code: 'revoke', message: `Cancels earlier Permit2 signatures${where}` })
  } catch {
    /* not Permit2 */
  }
}

/**
 * Approval events the simulation shows for the wallet's tokens, when the calldata did not say so itself. An ERC-20
 * Approval that does not raise the allowance is a router spending an existing one (OpenZeppelin emits it on
 * transferFrom) and is not a new right; a Permit2 Permit event uses a signature the wallet gave earlier.
 */
async function loggedRights(tx: EvmTx, logs: { address: string; topics: readonly string[]; data: string }[], flags: Flag[], approvals: EvmApproval[]) {
  const me = tx.from.toLowerCase()
  const seen = (token: string, spender: string) => approvals.some((a) => a.token.toLowerCase() === token.toLowerCase() && a.spender.toLowerCase() === spender.toLowerCase())
  const allowance = (token: string, spender: `0x${string}`) => client(tx.chainId).readContract({ address: token as `0x${string}`, abi: erc20Abi, functionName: 'allowance', args: [tx.from, spender] }).then((v) => v as bigint, () => undefined)
  for (const l of logs) {
    const t0 = l.topics[0]
    if (topicAddr(l.topics[1]).toLowerCase() !== me) continue
    if (t0 === TOPIC_APPROVAL_FOR_ALL) {
      if (hexToBigInt((l.data || '0x0') as Hex) !== 0n && !seen(l.address, topicAddr(l.topics[2]))) {
        flags.push({ level: 'block', code: 'approval-for-all', message: `The transaction gives ${short(topicAddr(l.topics[2]))} control of all your tokens in collection ${short(l.address)}` })
        approvals.push({ kind: 'nft', token: l.address as `0x${string}`, spender: topicAddr(l.topics[2]), amount: 'all tokens in the collection', unlimited: true })
      }
      continue
    }
    let r: { flag: Flag; approval?: EvmApproval } | undefined
    if (t0 === TOPIC_APPROVAL && l.topics.length === 3 && !seen(l.address, topicAddr(l.topics[2]))) {
      const value = hexToBigInt((l.data || '0x0') as Hex)
      const before = await allowance(l.address, topicAddr(l.topics[2]))
      if (before !== undefined && value <= before) continue
      r = await approvalVerdict(tx.chainId, tx.from, l.address as `0x${string}`, topicAddr(l.topics[2]), value, 'approve')
    } else if (t0 === TOPIC_APPROVAL && l.topics.length === 4 && !seen(l.address, topicAddr(l.topics[2])) && topicAddr(l.topics[2]) !== '0x0000000000000000000000000000000000000000')
      r = { flag: { level: 'warn', code: 'approve', message: `The transaction lets ${short(topicAddr(l.topics[2]))} take NFT #${hexToBigInt(l.topics[3] as Hex)}` }, approval: { kind: 'nft', token: l.address as `0x${string}`, spender: topicAddr(l.topics[2]), amount: `#${hexToBigInt(l.topics[3] as Hex)}`, unlimited: false } }
    else if ((t0 === TOPIC_PERMIT2_APPROVAL || t0 === TOPIC_PERMIT2_PERMIT) && l.topics.length === 4 && !seen(topicAddr(l.topics[2]), topicAddr(l.topics[3]))) {
      const amount = hexToBigInt(('0x' + (l.data || '0x').slice(2, 66)) as Hex)
      const expiration = hexToBigInt(('0x' + ((l.data || '0x').slice(66, 130) || '0')) as Hex)
      r = await approvalVerdict(tx.chainId, tx.from, topicAddr(l.topics[2]), topicAddr(l.topics[3]), amount, 'permit2', evmWhen(expiration))
      if (t0 === TOPIC_PERMIT2_PERMIT && r.flag.level !== 'info') r.flag = { level: 'warn', code: 'approve', message: `The transaction uses your earlier Permit2 signature: ${short(topicAddr(l.topics[3]))} can spend ${r.approval?.amount || ''}` }
    }
    if (r && r.flag.level !== 'info') {
      r.flag.code = r.flag.code === 'approve' ? 'approve-log' : r.flag.code
      flags.push(r.flag)
      if (r.approval) approvals.push(r.approval)
    }
  }
}

const GWEI = 10n ** 9n
const gwei = (w: bigint) => formatUnits(w, 9).replace(/(\.\d{2})\d+$/, '$1')

export async function analyzeEvm(tx: EvmTx): Promise<EvmAnalysis> {
  const c = client(tx.chainId)
  const flags: Flag[] = []
  const approvals: EvmApproval[] = []
  // calldata-level red flags
  await calldataRights(tx, flags, approvals)
  const result: EvmAnalysis = { changes: [], gas: 0n, feeWei: 0n, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, flags, approvals }
  if (evmChain(tx.chainId)?.noSimulate) {
    // no eth_simulateV1 on this chain: a transfer the wallet built itself is checked with eth_call, anything else is refused
    if (tx.expect) {
      try {
        await c.call({ account: tx.from, to: tx.to, value: tx.value, data: tx.data })
        result.changes = tx.expect
      } catch (e) {
        result.error = 'The transfer will fail: ' + String((e as any)?.shortMessage || (e as Error).message).split('\n')[0].slice(0, 120)
        flags.push({ level: 'block', code: 'sim-failed', message: result.error })
      }
    } else {
      result.error = 'This network does not show the result of an operation in advance, so the wallet does not sign site operations on it yet'
      flags.push({ level: 'block', code: 'sim-unavailable', message: result.error })
    }
  } else
    try {
      const sim = await c
        .simulateCalls({ account: tx.from, calls: [{ to: tx.to, value: tx.value, data: tx.data }], traceAssetChanges: true })
        .catch(async (e) => {
          // the node cannot simulate (custom networks, some public RPCs): a transfer the wallet built itself is
          // checked with eth_call instead, since its effect is known; anything else stays blocked below
          if (!tx.expect) throw e
          await c.call({ account: tx.from, to: tx.to, value: tx.value, data: tx.data })
          return null
        })
      if (!sim) {
        result.changes = tx.expect!
      } else {
        const r = sim.results[0]
        if (r.status !== 'success') {
          result.error = 'Simulation: the transaction will revert' + ((r as any).error?.shortMessage ? ` (${(r as any).error.shortMessage})` : '')
          flags.push({ level: 'block', code: 'sim-failed', message: result.error })
        }
        for (const a of sim.assetChanges || []) {
          const isNative = a.token.address.toLowerCase() === '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
          if (a.value.diff !== 0n) result.changes.push({ token: isNative ? 'native' : a.token.address, symbol: a.token.symbol || (isNative ? evmChain(tx.chainId)?.native || 'ETH' : '?'), decimals: a.token.decimals ?? 18, delta: a.value.diff })
        }
        // Approval / ApprovalForAll / Permit2 events with owner = the wallet
        await loggedRights(tx, (r.logs || []) as any, flags, approvals)
      }
    } catch (e) {
      result.error = 'The network could not simulate the transaction: ' + String((e as any)?.shortMessage || (e as Error).message).split('\n')[0].slice(0, 120)
      flags.push({ level: 'block', code: 'sim-unavailable', message: result.error })
    }
  try {
    result.gas = ((await c.estimateGas({ account: tx.from, to: tx.to, value: tx.value, data: tx.data })) * 12n) / 10n
    const fees = await c.estimateFeesPerGas()
    result.maxFeePerGas = fees.maxFeePerGas!
    result.maxPriorityFeePerGas = fees.maxPriorityFeePerGas!
    result.feeWei = result.gas * result.maxFeePerGas
    // a ceiling, as Bitcoin and Tron have: a priority fee far above the base fee is a node error or a lie
    // (viem's maxFeePerGas = 1.2 x base fee + priority fee)
    const base = result.maxFeePerGas > result.maxPriorityFeePerGas ? ((result.maxFeePerGas - result.maxPriorityFeePerGas) * 10n) / 12n : 0n
    const cap = base * 4n > 300n * GWEI ? base * 4n : 300n * GWEI
    if (result.maxPriorityFeePerGas > cap || result.maxFeePerGas > 3000n * GWEI)
      flags.push({ level: 'warn', code: 'fee-high', message: `The node asks for an unusually high fee: ${gwei(result.maxPriorityFeePerGas)} gwei on top of the base ${gwei(base)} gwei per unit of gas. The node is wrong or lying. Try again later` })
  } catch (e) {
    if (!result.error) {
      result.error = 'Could not estimate gas: ' + String((e as any)?.shortMessage || (e as Error).message).split('\n')[0].slice(0, 120)
      flags.push({ level: 'block', code: 'gas', message: result.error })
    }
  }
  return result
}

/** The node did not answer the broadcast and does not know the transaction: it may still land. */
export class EvmSendUnknownError extends Error {
  constructor(public hash: Hex) {
    super(`The network did not respond to the send. Transaction ${hash.slice(0, 10)}… may have gone through: check the history and the explorer before trying again`)
  }
}
const transportError = (e: unknown) => e instanceof HttpRequestError || e instanceof TimeoutError || (e instanceof BaseError && !!e.walk((x) => x instanceof HttpRequestError || x instanceof TimeoutError))

/**
 * Sign an EIP-1559 transaction with the wallet key and send it. Returns the hash. When the answer to the broadcast is
 * lost, the transaction is looked up by its hash and the same bytes are sent again (same nonce: never a second
 * transfer); only then is it reported, as EvmSendUnknownError with the hash, never as a plain failure to retry.
 */
export async function signAndSendEvm(key: Uint8Array, tx: EvmTx, a: EvmAnalysis): Promise<Hex> {
  const c = client(tx.chainId)
  const account = privateKeyToAccount(('0x' + toHex(key)) as Hex)
  if (account.address.toLowerCase() !== tx.from.toLowerCase()) throw new Error('The key does not match the sender address')
  const nonce = await c.getTransactionCount({ address: tx.from, blockTag: 'pending' })
  const t: TransactionSerializable = { type: 'eip1559', chainId: tx.chainId, nonce, to: tx.to, value: tx.value, data: tx.data, gas: a.gas, maxFeePerGas: a.maxFeePerGas, maxPriorityFeePerGas: a.maxPriorityFeePerGas }
  const signed = await account.signTransaction(t, { serializer: serializeTransaction })
  const hash = keccak256(signed)
  try {
    return await c.sendRawTransaction({ serializedTransaction: signed })
  } catch (e) {
    if (!transportError(e)) throw e // the node answered with a refusal: nothing was sent
    for (let i = 0; i < 3; i++) {
      if (await c.getTransaction({ hash }).then(() => true, () => false)) return hash
      try {
        return await c.sendRawTransaction({ serializedTransaction: signed })
      } catch (again) {
        if (/already known|known transaction|already imported/i.test(String((again as any)?.details || (again as any)?.shortMessage || again))) return hash
      }
      await new Promise((r) => setTimeout(r, 800 * (i + 1)))
    }
    if (await c.getTransaction({ hash }).then(() => true, () => false)) return hash
    throw new EvmSendUnknownError(hash)
  }
}

export async function waitEvm(chainId: number, hash: Hex): Promise<'confirmed' | 'failed'> {
  const r = await client(chainId).waitForTransactionReceipt({ hash, timeout: 180_000 })
  return r.status === 'success' ? 'confirmed' : 'failed'
}

/** personal_sign: a 0x-hex message is signed as its bytes, anything else as UTF-8 text (as MetaMask does). */
export async function signEvmMessage(key: Uint8Array, message: Hex | string) {
  const account = privateKeyToAccount(('0x' + toHex(key)) as Hex)
  return account.signMessage({ message: typeof message === 'string' && isHex(message, { strict: true }) && message.length % 2 === 0 ? { raw: message as Hex } : String(message) })
}
export async function signEvmTypedData(key: Uint8Array, typed: any) {
  const account = privateKeyToAccount(('0x' + toHex(key)) as Hex)
  const { domain, types, primaryType, message } = typed
  const t = { ...types }
  delete t.EIP712Domain
  return account.signTypedData({ domain, types: t, primaryType, message })
}

/* ---------------- typed data (EIP-712) ---------------- */
const PERMIT_TYPES = /^Permit(Single|Batch|TransferFrom|BatchTransferFrom|WitnessTransferFrom|BatchWitnessTransferFrom)?$/

/** Typed-data requests that hand over spending rights without a transaction (quick check, no network). */
export function typedDataFlags(typed: any): Flag[] {
  const p = String(typed?.primaryType || '')
  const name = String(typed?.domain?.name || '')
  if (PERMIT_TYPES.test(p) || /permit2/i.test(name)) return [{ level: 'warn', code: 'permit', message: 'Permit signature: lets someone spend your tokens without a separate transaction. Sign only on a site you trust' }]
  if (isOrder(typed)) return [{ level: 'warn', code: 'order', message: 'Marketplace order signature: a buyer can fill it without you' }]
  return []
}
const isOrder = (typed: any) =>
  ['OrderComponents', 'BulkOrder'].includes(String(typed?.primaryType || '')) ||
  (/^(Order|Root|MakerOrder|Maker|SignatureData)$/.test(String(typed?.primaryType || '')) && /seaport|blur|looksrare|x2y2|element|rarible|opensea|magic ?eden/i.test(String(typed?.domain?.name || '')))

export interface TypedAnalysis {
  flags: Flag[]
  /** rows for the window: what the signature allows, to whom, how much, until when */
  details: { label: string; value: string }[]
  approvals: EvmApproval[]
  /** true when the signature hands over a right to spend or sell the wallet's assets (the password is asked) */
  grantsSpend: boolean
}

const SEAPORT_ITEM = ['NATIVE', 'ERC20', 'ERC721', 'ERC1155', 'ERC721 (any in the collection)', 'ERC1155 (any in the collection)']
const NATIVE_TOKEN = '0x0000000000000000000000000000000000000000'

/**
 * What a typed-data signature does: Permit (EIP-2612 and DAI), Permit2 (PermitSingle, PermitBatch, PermitTransferFrom
 * and the witness forms), Seaport orders (OrderComponents, BulkOrder) and Blur orders. Spender, amount in token units
 * and deadline are shown; an unlimited allowance and an order that gives the wallet's items away for nothing are
 * blocked; a Merkle-root order (Blur Root) that cannot be shown is blocked too.
 */
export async function analyzeTypedData(typed: any, chainId: number, owner: `0x${string}`): Promise<TypedAnalysis> {
  const out: TypedAnalysis = { flags: [], details: [], approvals: [], grantsSpend: false }
  const p = String(typed?.primaryType || '')
  const m = typed?.message || {}
  const domainName = String(typed?.domain?.name || '')
  const verifying = isAddr(typed?.domain?.verifyingContract) ? (typed.domain.verifyingContract as `0x${string}`) : undefined
  const row = (label: string, value: string) => out.details.push({ label, value })
  const grant = async (token: unknown, spender: unknown, amount: unknown, kind: 'permit' | 'permit2', expires?: string) => {
    out.grantsSpend = true
    const a = big(amount)
    if (!isAddr(token) || !isAddr(spender) || a === undefined) {
      out.flags.push({ level: 'block', code: 'permit-unreadable', message: 'Could not read the token, spender or amount of the approval: blind signing is not allowed' })
      return
    }
    const r = await approvalVerdict(chainId, owner, token, spender, a, kind, expires)
    if (r.flag.level === 'info') r.flag.message = `${kind === 'permit2' ? 'Permit2' : 'Permit'}: approval for 0 (spends nothing)`
    else r.flag.code = r.flag.code === 'approve' ? 'permit' : r.flag.code
    out.flags.push(r.flag)
    if (r.approval) out.approvals.push(r.approval)
    row('Approved spender', spender)
    row('Token', token)
    row('Amount', r.approval?.amount || '0')
    if (expires) row('Expires', expires)
  }

  // which Permit it is comes from the declared type, the fields the signature really covers: a message with both
  // `allowed: false` and `value: max` under an ERC-2612 type is a full permit, not a DAI revoke
  const permitFields = new Set<string>(Array.isArray(typed?.types?.Permit) ? typed.types.Permit.map((f: any) => String(f?.name)) : Object.keys(m))
  const daiPermit = permitFields.has('allowed') && !permitFields.has('value')
  if (p === 'Permit' && permitFields.has('allowed') && permitFields.has('value')) {
    out.grantsSpend = true
    out.flags.push({ level: 'block', code: 'permit-unreadable', message: 'The Permit type has both an amount and an on/off switch: blind signing is not allowed' })
  } else if (p === 'Permit' && verifying && daiPermit && 'allowed' in m) {
    // DAI-style: allowed = true is an unlimited allowance
    out.grantsSpend = !!m.allowed
    row('Approved spender', String(m.spender))
    row('Token', verifying)
    row('Amount', m.allowed ? 'unlimited' : 'revoke')
    row('Expires', evmWhen(m.expiry))
    if (m.allowed) {
      out.flags.push({ level: 'block', code: 'unlimited-approve', message: `Unlimited Permit signature: ${isAddr(m.spender) ? short(m.spender) : '?'} could take all of this token. This is how wallets get drained` })
      if (isAddr(m.spender)) out.approvals.push({ kind: 'permit', token: verifying, spender: m.spender, amount: 'unlimited', unlimited: true, expires: evmWhen(m.expiry) })
    } else out.flags.push({ level: 'info', code: 'revoke', message: 'The Permit signature revokes the approval' })
  } else if (p === 'Permit' && (permitFields.has('value') || 'value' in m)) {
    if (!verifying) out.flags.push({ level: 'block', code: 'permit-unreadable', message: 'Permit without a token address (verifyingContract): blind signing is not allowed' })
    else await grant(verifying, m.spender, m.value, 'permit', evmWhen(m.deadline))
  } else if (p === 'PermitSingle' || p === 'PermitBatch') {
    const list = p === 'PermitSingle' ? [m.details] : Array.isArray(m.details) ? m.details : []
    if (!list.length) out.flags.push({ level: 'block', code: 'permit-unreadable', message: 'Permit2 without a token list: blind signing is not allowed' })
    for (const d of list.slice(0, 20)) await grant(d?.token, m.spender, d?.amount, 'permit2', evmWhen(d?.expiration))
    if (list.length > 20) out.flags.push({ level: 'block', code: 'permit-too-many', message: `Permit2 for ${list.length} tokens at once: the wallet cannot show that many` })
    row('Signature valid until', evmWhen(m.sigDeadline))
  } else if (/^Permit(Batch)?(Witness)?TransferFrom$/.test(p)) {
    // a one-time pull of exactly this amount by the spender (UniswapX and other intents use the witness forms)
    const list = Array.isArray(m.permitted) ? m.permitted : m.permitted ? [m.permitted] : []
    if (!list.length) out.flags.push({ level: 'block', code: 'permit-unreadable', message: 'Permit2 without a token list: blind signing is not allowed' })
    for (const d of list.slice(0, 20)) await grant(d?.token, m.spender, d?.amount, 'permit2', evmWhen(m.deadline))
    if (list.length > 20) out.flags.push({ level: 'block', code: 'permit-too-many', message: `Permit2 for ${list.length} tokens at once: the wallet cannot show that many` })
    if (/Witness/.test(p)) out.flags.push({ level: 'info', code: 'permit-witness', message: 'The signature also places a swap order: the tokens are taken once, when the order is filled' })
  } else if (p === 'OrderComponents' || p === 'BulkOrder') {
    const orders: any[] = []
    const walk = (x: any, depth: number) => {
      if (orders.length > 50 || depth > 24 || !x || typeof x !== 'object') return
      if (Array.isArray(x.offer) && Array.isArray(x.consideration)) orders.push(x)
      else if (Array.isArray(x)) x.forEach((y) => walk(y, depth + 1))
      else if (Array.isArray(x.tree)) walk(x.tree, depth + 1)
    }
    walk(p === 'BulkOrder' ? m : [m], 0)
    out.grantsSpend = true
    if (!orders.length || orders.length > 50) out.flags.push({ level: 'block', code: 'order-unreadable', message: 'Could not read the Seaport orders: blind signing is not allowed' })
    let free = false
    for (const o of orders.slice(0, 50)) {
      const give = await Promise.all(o.offer.map((i: any) => seaportItem(chainId, owner, i)))
      const mine = o.consideration.filter((i: any) => isAddr(i?.recipient) && i.recipient.toLowerCase() === owner.toLowerCase())
      const get = await Promise.all(mine.map((i: any) => seaportItem(chainId, owner, i)))
      const others = o.consideration.length - mine.length
      if (o.offer.length && !mine.some((i: any) => (big(i?.startAmount) ?? 0n) > 0n || (big(i?.endAmount) ?? 0n) > 0n)) free = true
      row('You give', give.join(', ') || 'nothing')
      row('You get', get.join(', ') || 'nothing')
      if (others) row('To other recipients', `${others} item${others === 1 ? '' : 's'}`)
      row('Valid until', evmWhen(o.endTime))
    }
    if (free) out.flags.push({ level: 'block', code: 'order-free', message: 'The order gives away your assets and pays you nothing: this is how NFTs get stolen' })
    else if (orders.length) out.flags.push({ level: 'warn', code: 'order', message: `Seaport order signature${orders.length > 1 ? ` (${orders.length} orders)` : ''}: a buyer can fill it without you until it expires` })
  } else if (/blur/i.test(domainName) && p === 'Root') {
    out.grantsSpend = true
    out.flags.push({ level: 'block', code: 'order-unreadable', message: 'Blur order batch signature (Merkle root): the wallet cannot show what is inside' })
  } else if (/blur/i.test(domainName) && p === 'Order') {
    out.grantsSpend = true
    const sell = String(m.side) === '1'
    const pay = isAddr(m.paymentToken) && m.paymentToken !== NATIVE_TOKEN ? await tokenInfo(chainId, m.paymentToken, owner) : { decimals: 18, symbol: evmChain(chainId)?.native || 'ETH' }
    const price = big(m.price) ?? 0n
    row(sell ? 'You sell' : 'You buy', `${isAddr(m.collection) ? short(m.collection) : '?'} #${String(m.tokenId)} × ${String(m.amount ?? 1)}`)
    row('Price', amountText(price, pay))
    row('Valid until', evmWhen(m.expirationTime))
    if (sell && price === 0n) out.flags.push({ level: 'block', code: 'order-free', message: 'The Blur order sells the NFT for zero: this is how NFTs get stolen' })
    else out.flags.push({ level: 'warn', code: 'order', message: `Blur order signature: a ${sell ? 'buyer' : 'seller'} can fill it without you until it expires` })
  } else if (isOrder(typed) || /Order/.test(p)) {
    out.grantsSpend = true
    out.flags.push({ level: 'warn', code: 'order', message: `Order signature (${p.slice(0, 40)}${domainName ? ', ' + domainName.slice(0, 40) : ''}): it can be filled without you. Check the text below` })
  } else if (/permit2/i.test(domainName)) {
    out.grantsSpend = true
    out.flags.push({ level: 'block', code: 'permit-unreadable', message: `Unknown Permit2 signature (${p.slice(0, 40)}): blind signing is not allowed` })
  }
  if (typed?.domain?.chainId !== undefined && Number(typed.domain.chainId) !== chainId) out.flags.push({ level: 'block', code: 'chain', message: 'The signature is for another network' })
  // a spending signature with no network in it is valid on every network where the same contract lives
  else if (out.grantsSpend && typed?.domain?.chainId === undefined) out.flags.push({ level: 'warn', code: 'no-chain', message: 'The signature names no network: it also works on other networks where this contract exists' })
  return out
}

async function seaportItem(chainId: number, owner: `0x${string}`, i: any): Promise<string> {
  const type = Number(i?.itemType)
  const start = big(i?.startAmount) ?? 0n
  const end = big(i?.endAmount) ?? start
  const amount = start > end ? start : end
  const token = isAddr(i?.token) ? i.token : NATIVE_TOKEN
  if (type === 0) return `${formatUnits(amount, 18)} ${evmChain(chainId)?.native || 'ETH'}`
  if (type === 1) return amountText(amount, await tokenInfo(chainId, token, owner))
  if (type === 2 || type === 3) return `NFT ${short(token)} #${String(i?.identifierOrCriteria)}${type === 3 ? ` × ${amount}` : ''}`
  return `${SEAPORT_ITEM[type] || 'unknown type'} ${short(token)}`
}

export const evmUi = (v: bigint, d: number) => formatUnits(v, d)
