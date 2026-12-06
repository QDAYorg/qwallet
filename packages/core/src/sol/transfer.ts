// Our own SOL / SPL transfers: classify the recipient, build the message with a tight compute limit,
// read balances, send and confirm.
import { fromB64, toB64 } from '../bytes'
import { RpcError, type Rpc } from '../rpc'
import { explainSimError } from './analyze'
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, b58, compileMessage, formatUnits, getAta, ix, parseUnits, readU64, serializeTransaction, type Bytes, type Instruction } from './tx'

export const RENT_EXEMPT_EMPTY = 890_880n
export type AccountKind = 'missing' | 'wallet' | 'program' | 'mint' | 'token-account' | 'other'

export async function classify(rpc: Rpc, address: string): Promise<AccountKind> {
  const v = (await rpc<any>('getAccountInfo', [address, { encoding: 'base64', commitment: 'confirmed' }]))?.value
  if (!v) return 'missing'
  if (v.executable) return 'program'
  const d = fromB64(v.data[0])
  if (v.owner === '11111111111111111111111111111111') return d.length === 0 ? 'wallet' : 'other'
  if (v.owner === TOKEN_PROGRAM) return d.length === 82 ? 'mint' : d.length === 165 ? 'token-account' : 'other'
  if (v.owner === TOKEN_2022_PROGRAM) return d.length === 82 ? 'mint' : d.length === 165 ? 'token-account' : d[165] === 1 ? 'mint' : d[165] === 2 ? 'token-account' : 'other'
  return 'other'
}

export interface SolToken {
  mint: string // 'SOL' for native
  decimals: number
  amount: bigint
  program?: string
}

/** Popular mainnet tokens, checked directly when the RPC does not allow listing token accounts. */
export const POPULAR_MINTS = [
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', // JitoSOL
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', // mSOL
  'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v', // JupSOL
  'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', // JUP
  'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', // BONK
  'So11111111111111111111111111111111111111112' // wrapped SOL
]

async function tokensByAta(rpc: Rpc, owner: string, mints: string[]): Promise<SolToken[]> {
  const pairs = mints.flatMap((m) => [TOKEN_PROGRAM, TOKEN_2022_PROGRAM].map((p) => ({ mint: m, program: p, ata: getAta(owner, m, p) })))
  const r = (await rpc<any>('getMultipleAccounts', [pairs.map((x) => x.ata), { encoding: 'jsonParsed', commitment: 'confirmed' }])).value as any[]
  const out: SolToken[] = []
  r.forEach((acc, i) => {
    const info = acc?.data?.parsed?.info
    if (info && BigInt(info.tokenAmount.amount) > 0n) out.push({ mint: pairs[i].mint, decimals: info.tokenAmount.decimals, amount: BigInt(info.tokenAmount.amount), program: pairs[i].program })
  })
  return out
}

/** getBalance's value: a non-negative integer, or the answer is broken (an error, never a negative balance). */
function lamports(r: any): bigint {
  const v = r?.value
  if (!(typeof v === 'number' && Number.isSafeInteger(v) && v >= 0)) throw new Error('The Solana node returned an invalid balance')
  return BigInt(v)
}

/** SOL and token balances. `partial` means the RPC refused to list token accounts and only known mints were checked. */
export async function solBalancesDetailed(rpc: Rpc, owner: string, extraMints: string[] = []): Promise<{ tokens: SolToken[]; partial: boolean }> {
  try {
    return { tokens: await solBalances(rpc, owner), partial: false }
  } catch (e) {
    const sol = await rpc<any>('getBalance', [owner, { commitment: 'confirmed' }])
    const mints = [...new Set([...POPULAR_MINTS, ...extraMints])]
    return { tokens: [{ mint: 'SOL', decimals: 9, amount: lamports(sol) }, ...(await tokensByAta(rpc, owner, mints))], partial: true }
  }
}

export async function solBalances(rpc: Rpc, owner: string): Promise<SolToken[]> {
  const [sol, a, b] = await Promise.all([
    rpc<any>('getBalance', [owner, { commitment: 'confirmed' }]),
    rpc<any>('getTokenAccountsByOwner', [owner, { programId: TOKEN_PROGRAM }, { encoding: 'jsonParsed', commitment: 'confirmed' }]),
    rpc<any>('getTokenAccountsByOwner', [owner, { programId: TOKEN_2022_PROGRAM }, { encoding: 'jsonParsed', commitment: 'confirmed' }])
  ])
  const out: SolToken[] = [{ mint: 'SOL', decimals: 9, amount: lamports(sol) }]
  for (const [program, list] of [[TOKEN_PROGRAM, a?.value || []], [TOKEN_2022_PROGRAM, b?.value || []]] as const) {
    for (const acc of list) {
      const info = acc.account?.data?.parsed?.info
      if (!info || acc.pubkey !== getAta(owner, info.mint, program)) continue // only the associated account can be sent from
      const amount = BigInt(info.tokenAmount.amount)
      if (amount > 0n) out.push({ mint: info.mint, decimals: info.tokenAmount.decimals, amount, program })
    }
  }
  return out
}

// Token-2022 extensions that do not change what a plain transfer does
const SAFE_EXTENSIONS = new Set(['metadataPointer', 'tokenMetadata', 'mintCloseAuthority', 'interestBearingConfig', 'groupPointer', 'groupMemberPointer', 'tokenGroup', 'tokenGroupMember', 'scaledUiAmountConfig'])

export interface BuiltTransfer {
  message: Bytes
  lastValidBlockHeight: number
  decimals: number
  amount: bigint
  createsAccount: boolean
}

async function simulateOnce(rpc: Rpc, message: Bytes) {
  return (await rpc<any>('simulateTransaction', [toB64(serializeTransaction([new Uint8Array(64)], message)), { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed' }])).value
}

export async function buildSolTransfer(rpc: Rpc, o: { owner: string; to: string; mint: string; amount: string; priority: boolean }): Promise<BuiltTransfer> {
  const isSol = o.mint === 'SOL'
  let program = TOKEN_PROGRAM
  let decimals = 9
  if (!isSol) {
    const v = (await rpc<any>('getAccountInfo', [o.mint, { encoding: 'jsonParsed', commitment: 'confirmed' }]))?.value
    if (!v || (v.owner !== TOKEN_PROGRAM && v.owner !== TOKEN_2022_PROGRAM) || v.data?.parsed?.type !== 'mint') throw new Error('This token was not found on the selected network')
    program = v.owner
    decimals = v.data.parsed.info.decimals
    const unsafe = (v.data.parsed.info.extensions || []).map((e: any) => e.extension).filter((e: string) => !SAFE_EXTENSIONS.has(e))
    if (unsafe.length) throw new Error(`This token has special rules (${unsafe.join(', ')}): transfers of it are not supported yet`)
  }
  const amount = parseUnits(o.amount, decimals)
  if (amount <= 0n) throw new Error('The amount must be more than zero')
  const source = isSol ? o.owner : getAta(o.owner, o.mint, program)
  const dest = isSol ? o.to : getAta(o.to, o.mint, program)
  const pre = (await rpc<any>('getMultipleAccounts', [isSol ? [o.owner, dest] : [o.owner, source, dest], { encoding: 'base64', commitment: 'confirmed' }])).value
  const ownerAcc = pre[0]
  const sourceAcc = isSol ? pre[0] : pre[1]
  const destAcc = isSol ? pre[1] : pre[2]
  if (!ownerAcc) throw new Error('The wallet has no SOL to pay the fee')
  if (isSol) {
    if (!destAcc && amount < RENT_EXEMPT_EMPTY) throw new Error('Send at least 0.00089 SOL to a new address: this is the minimum for a new Solana account')
    if (BigInt(ownerAcc.lamports) < amount + 5000n) throw new Error('Not enough SOL to cover the fee')
  } else {
    if (!sourceAcc) throw new Error('The wallet does not hold this token')
    if (readU64(fromB64(sourceAcc.data[0]), 64) < amount) throw new Error('Not enough tokens')
  }
  const createsAccount = !isSol && !destAcc
  const transfer: Instruction[] = isSol
    ? [ix.systemTransfer(o.owner, o.to, amount)]
    : [...(createsAccount ? [ix.createAtaIdempotent(o.owner, o.to, o.mint, program)] : []), ix.transferChecked(source, o.mint, dest, o.owner, amount, decimals, program)]
  const bh = (await rpc<any>('getLatestBlockhash', [{ commitment: 'confirmed' }])).value
  const first = await simulateOnce(rpc, compileMessage(o.owner, transfer, bh.blockhash))
  if (first.err) throw new Error(explainSimError(first.err, first.logs))
  const units = Math.min(1_400_000, Math.ceil((first.unitsConsumed || 30_000) * 1.2) + 1000)
  let price = 0n
  if (o.priority) {
    const fees = ((await rpc<any[]>('getRecentPrioritizationFees', [[o.owner]]).catch(() => [])) || []).map((f) => Number(f.prioritizationFee)).filter((x) => x > 0).sort((a, b) => a - b)
    if (fees.length) price = BigInt(Math.min(2_000_000, fees[Math.floor(fees.length * 0.75)]))
  }
  const message = compileMessage(o.owner, [ix.computeUnitLimit(units), ...(price ? [ix.computeUnitPrice(price)] : []), ...transfer], bh.blockhash)
  return { message, lastValidBlockHeight: bh.lastValidBlockHeight, decimals, amount, createsAccount }
}

export const wireTx = (signatures: Bytes[], message: Bytes) => toB64(serializeTransaction(signatures, message))

export async function sendSol(rpc: Rpc, txB64: string, skipPreflight = false): Promise<string> {
  return rpc<string>('sendTransaction', [txB64, { encoding: 'base64', skipPreflight, preflightCommitment: 'confirmed', maxRetries: 0 }])
}

/**
 * Send a signed transaction whose signature is known. A refusal from the node (preflight error) is thrown; a lost
 * answer (timeout, reset, 5xx) is not a failure: the transaction may have gone through, so the signature comes back
 * with `uncertain` and confirmSol re-sends the same bytes until it lands or the blockhash expires. A retry by the user
 * would build a new transaction and pay twice.
 */
export async function sendSolKnown(rpc: Rpc, txB64: string, signature: string): Promise<{ signature: string; uncertain?: boolean }> {
  try {
    return { signature: await sendSol(rpc, txB64) }
  } catch (e) {
    if (e instanceof RpcError && e.code !== undefined && e.code !== 429 && !(e.code >= 500 && e.code < 600)) throw e
    return { signature, uncertain: true }
  }
}

/** Re-broadcast until confirmed, failed or the blockhash is too old. */
export async function confirmSol(rpc: Rpc, txB64: string, signature: string, lastValidBlockHeight?: number): Promise<{ status: 'confirmed' | 'failed' | 'expired'; error?: string }> {
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, i === 0 ? 700 : 2000))
    const s = (await rpc<any>('getSignatureStatuses', [[signature]]).catch(() => null))?.value?.[0]
    if (s?.err) return { status: 'failed', error: explainSimError(s.err) }
    if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) return { status: 'confirmed' }
    if (lastValidBlockHeight) {
      const h = await rpc<number>('getBlockHeight', [{ commitment: 'confirmed' }]).catch(() => 0)
      if (h > lastValidBlockHeight) {
        const again = (await rpc<any>('getSignatureStatuses', [[signature], { searchTransactionHistory: true }]).catch(() => null))?.value?.[0]
        if (again && !again.err) return { status: 'confirmed' }
        return { status: 'expired', error: 'The network did not accept the transaction in time. No money was taken, you can try again' }
      }
    }
    if (i % 2 === 1) await sendSol(rpc, txB64, true).catch(() => undefined)
  }
  return { status: 'expired', error: 'No confirmation from the network' }
}

/**
 * A transaction the wallet only signed and the website sends itself (Jupiter and most Solana sites do this):
 * waits up to two minutes for it to land and says how it ended, or null if it never showed up (the site may
 * have dropped it). It is never re-sent from here. When the wallet is the fee payer its signature is the
 * transaction id; otherwise the wallet's new transactions are searched for its signature.
 */
export async function watchSolSigned(rpc: Rpc, owner: string, ourSig: string, feePayer: boolean, timeoutMs = 120_000): Promise<{ id: string; status: 'confirmed' | 'failed'; error?: string } | null> {
  const end = Date.now() + timeoutMs
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const seen = new Set<string>()
  if (!feePayer) for (const x of (await rpc<any[]>('getSignaturesForAddress', [owner, { limit: 15 }]).catch(() => null)) || []) seen.add(x.signature)
  while (Date.now() < end) {
    await wait(feePayer ? 2000 : 3000)
    if (feePayer) {
      const s = (await rpc<any>('getSignatureStatuses', [[ourSig], { searchTransactionHistory: true }]).catch(() => null))?.value?.[0]
      if (s?.err) return { id: ourSig, status: 'failed', error: explainSimError(s.err) }
      if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) return { id: ourSig, status: 'confirmed' }
      continue
    }
    for (const x of (await rpc<any[]>('getSignaturesForAddress', [owner, { limit: 15, commitment: 'confirmed' }]).catch(() => null)) || []) {
      if (seen.has(x.signature)) continue
      const tx = await rpc<any>('getTransaction', [x.signature, { encoding: 'json', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]).catch(() => null)
      if (!tx) continue
      seen.add(x.signature)
      if (tx.transaction?.signatures?.includes(ourSig)) return { id: x.signature, status: x.err ? 'failed' : 'confirmed', error: x.err ? explainSimError(x.err) : undefined }
    }
  }
  return null
}

export const solUi = (raw: bigint, decimals: number) => formatUnits(raw, decimals)
