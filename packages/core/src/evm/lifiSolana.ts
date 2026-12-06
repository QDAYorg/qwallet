// From Solana to an EVM network through LI.FI: what its Solana transaction may contain and how it is checked
// before anything is signed. LI.FI answers with one unsigned v0 transaction (base64, one empty signature slot,
// this wallet the fee payer and only signer, a recent blockhash of its own). As of November 2026 four bridges
// answer from Solana: NEAR Intents (a plain transfer to a one-time deposit address), Relay (its depository
// program), Layerswap (a transfer with a memo) and LI.FI Intents (an order whose data names the receiver).
// In the first three the receiver on the other network is not in the transaction at all: it is the bridge's
// promise. NEAR Intents can be asked directly (its own API knows the deposit address and the receiver bound to
// it); LI.FI Intents is read from the order. What leaves the wallet is checked by the simulation in any case.
import { getJson, RpcError } from '../rpc'
import { fromB64, toHex } from '../bytes'
import type { Flag, SolAnalysis } from '../sol/analyze'
import { ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, decodeMessage, formatUnits, getAta, parseTransaction, readU32, readU64, type Bytes, type DecodedMessage } from '../sol/tx'
import type { SwapQuote, SwapRequest } from './lifi'
import { LIFI_NATIVE, LIFI_SOL, LIFI_SOLANA } from './swapTokens'

export const LIFI_INTENTS_PROGRAM = 'LiFiRp8RM7nJUZyUYC9FPPpDr7sAy5XPfBN6ABzBgT7'
export const RELAY_DEPOSITORY_PROGRAM = '99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2'
/** LI.FI's own program at the head of every route: read-only accounts (the Clock and a config), no money moves. */
export const LIFI_SOL_TAG_PROGRAM = '3i5JeuZuUxeKtVysUnwQNGerJP2bSMX9fTFfS4Nxe3Br'
/** Where LI.FI's fixed fee goes on Solana (SOL directly, tokens to its token accounts). */
export const LIFI_SOL_FEE_WALLET = '34FKjAdVcTax2DHqV2XnbXa9J3zmyKcFuFKWbcmgxjgm'
/**
 * The only programs a LI.FI transaction from Solana may call, pinned like the Diamond on EVM networks: a changed or
 * forged answer cannot make the wallet call anything else. A bridge that starts answering with a program of its
 * own is refused until it is reviewed and added here.
 */
export const LIFI_SOL_PROGRAMS: Record<string, string> = {
  [COMPUTE_BUDGET_PROGRAM]: 'Compute Budget',
  [SYSTEM_PROGRAM]: 'System',
  [TOKEN_PROGRAM]: 'Token',
  [TOKEN_2022_PROGRAM]: 'Token-2022',
  [ATA_PROGRAM]: 'Associated Token',
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: 'Memo',
  Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo: 'Memo',
  [LIFI_SOL_TAG_PROGRAM]: 'LI.FI',
  [LIFI_INTENTS_PROGRAM]: 'LI.FI Intents',
  [RELAY_DEPOSITORY_PROGRAM]: 'Relay'
}
/**
 * SOL a route may take beyond the quote: rent of the accounts it opens (a deposit address's token account is
 * 0.00204 SOL). The network fee is shown on its own and is not counted here.
 */
export const SOL_RENT_CAP = 5_000_000n
export const NEAR_1CLICK_STATUS = 'https://1click.chaindefuser.com/v0/status'

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
const sameEvm = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase()

export interface SvmRoute {
  message: Bytes
  m: DecodedMessage
  signatures: Bytes[]
}
/** LI.FI's Solana transaction split into its message and signature slots; null when it does not parse. */
export function readSvmTx(data: string): SvmRoute | null {
  try {
    const { signatures, message } = parseTransaction(fromB64(data))
    return { message, m: decodeMessage(message), signatures }
  } catch {
    return null
  }
}

/** A 32-byte ABI word of an EVM address or a number, as hex. */
const word = (v: string | bigint) => (typeof v === 'bigint' ? v.toString(16) : v.toLowerCase().replace(/^0x/, '')).padStart(64, '0')
/**
 * A LI.FI Intents order pays this output: somewhere in its data the words (destination chain, token, amount,
 * receiver) stand in a row, the amount no less than the minimum.
 */
export function intentPays(data: Bytes, o: { chainId: number; token: string; minAmount: bigint; receiver: string }): boolean {
  const hex = toHex(data)
  const head = word(BigInt(o.chainId)) + word(o.token === LIFI_NATIVE ? '0x' : o.token)
  for (let i = hex.indexOf(head); i >= 0; i = hex.indexOf(head, i + 1)) {
    if (i % 2 || i + 256 > hex.length) continue
    const amount = BigInt('0x' + hex.slice(i + 128, i + 192))
    if (hex.slice(i + 192, i + 256) === word(o.receiver) && amount >= o.minAmount) return true
  }
  return false
}

/**
 * Everything in LI.FI's Solana transaction that can be checked without a network: it parses, this wallet is the
 * fee payer and the only signer (nothing pre-signed), it calls only the pinned programs, it is not a durable-nonce
 * transaction, and a LI.FI Intents order names this wallet's EVM address on the chosen network. Any miss is a block.
 */
export function checkSvmTx(q: SwapQuote, want: SwapRequest): Flag[] {
  const flags: Flag[] = []
  const block = (code: string, message: string) => flags.push({ level: 'block', code: 'lifi-' + code, message })
  if (q.tx?.kind !== 'svm') return flags
  if (want.fromChain !== LIFI_SOLANA) {
    block('svm', 'LI.FI sent a Solana transaction for a swap from another network')
    return flags
  }
  const r = readSvmTx(q.tx.data)
  if (!r) {
    block('calldata', 'Could not read the Solana transaction from LI.FI: blind signing is not allowed')
    return flags
  }
  const { m, signatures } = r
  if (m.numRequiredSignatures !== 1 || signatures.length !== 1 || m.accountKeys[0] !== want.fromAddress) block('signers', 'Someone besides this wallet must sign the LI.FI transaction: the wallet does not sign those')
  else if (signatures[0].some((b) => b !== 0)) block('signers', 'Someone has already signed the LI.FI transaction')
  const foreign = [...new Set(m.instructions.map((i) => i.programId))].filter((p) => !LIFI_SOL_PROGRAMS[p])
  if (foreign.length) block('program', `The transaction calls a program that is not on the LI.FI list (${short(foreign[0])}): the wallet does not sign it`)
  if (m.instructions.some((i) => i.programId === SYSTEM_PROGRAM && i.data.length >= 4 && readU32(i.data, 0) === 4)) block('nonce', 'Deferred transaction (durable nonce): the wallet does not sign these through LI.FI')
  const orders = m.instructions.filter((i) => i.programId === LIFI_INTENTS_PROGRAM)
  if (orders.length && !orders.some((i) => intentPays(i.data, { chainId: want.toChain, token: want.toToken, minAmount: q.toAmountMin, receiver: want.toAddress }))) block('receiver', `The LI.FI Intents order does not have your address ${short(want.toAddress)} as the recipient on the chosen network`)
  return flags
}

/** How the receiver on the other network is known: read from the order, confirmed by the bridge, or only promised. */
export type ReceiverCheck = 'order' | 'bridge' | 'promise'

/**
 * Where a deposit-style route sends the money: transfers out of this wallet (SOL, or the token from its own token
 * account) to anyone but LI.FI's fee wallet. A token transfer names a token account; its owner comes from the
 * account-creating instruction next to it (a deposit address is new, so the route opens its token account).
 */
export function depositsOf(m: DecodedMessage, wallet: string, mint?: string): { owner?: string; account: string; amount: bigint }[] {
  const keys = m.accountKeys
  const owners = new Map<string, string>()
  const feeAccount = (mint: string | undefined, program: string) => !!mint && mint !== LIFI_SOL && getAta(LIFI_SOL_FEE_WALLET, mint, program)
  for (const ins of m.instructions) if (ins.programId === ATA_PROGRAM && ins.accounts.length >= 3 && (ins.data.length === 0 || ins.data[0] <= 1)) owners.set(keys[ins.accounts[1]], keys[ins.accounts[2]])
  const out: { owner?: string; account: string; amount: bigint }[] = []
  for (const ins of m.instructions) {
    const acc = (k: number) => keys[ins.accounts[k]] as string | undefined
    if (ins.programId === SYSTEM_PROGRAM && ins.data.length >= 12 && readU32(ins.data, 0) === 2 && acc(0) === wallet && acc(1) && acc(1) !== LIFI_SOL_FEE_WALLET) out.push({ owner: acc(1), account: acc(1)!, amount: readU64(ins.data, 4) })
    if ((ins.programId === TOKEN_PROGRAM || ins.programId === TOKEN_2022_PROGRAM) && ins.data.length >= 9) {
      // Transfer (3): source, dest, authority; TransferChecked (12): source, mint, dest, authority
      const [dest, auth, token] = ins.data[0] === 3 ? [acc(1), acc(2), mint] : ins.data[0] === 12 ? [acc(2), acc(3), acc(1)] : [undefined, undefined, undefined]
      if (!dest || auth !== wallet) continue
      const owner = owners.get(dest)
      if (owner === LIFI_SOL_FEE_WALLET || dest === feeAccount(token, ins.programId)) continue
      out.push({ owner, account: dest, amount: readU64(ins.data, 1) })
    }
  }
  return out
}

/**
 * NEAR Intents knows each deposit address and the order bound to it: asked directly (not through LI.FI), it must
 * name this wallet's EVM address as the receiver, this Solana wallet for refunds, the amount the transaction
 * deposits and a minimum no lower than the quote's. A mismatch or an address NEAR does not know is a block; no
 * answer at all leaves the receiver as the bridge's promise (a warning).
 */
export async function checkNearDeposit(m: DecodedMessage, q: SwapQuote, want: SwapRequest): Promise<{ flags: Flag[]; receiver: ReceiverCheck }> {
  const block = (code: string, message: string) => ({ flags: [{ level: 'block' as const, code: 'lifi-' + code, message }], receiver: 'promise' as const })
  const unchecked = (why: string) => ({ flags: [{ level: 'warn' as const, code: 'lifi-near-unchecked', message: `${why}: only the NEAR Intents bridge vouches for the recipient address on the other network` }], receiver: 'promise' as const })
  const deps = depositsOf(m, want.fromAddress, want.fromToken)
  if (deps.length !== 1 || !deps[0].owner) return unchecked('Could not find the NEAR Intents deposit address in the transaction')
  const dep = deps[0]
  let r: any
  try {
    r = await getJson(`${NEAR_1CLICK_STATUS}?depositAddress=${encodeURIComponent(dep.owner!)}`, { retries: 1, timeoutMs: 10000 })
  } catch (e) {
    if (e instanceof RpcError && e.code === 404) return block('near-unknown', 'NEAR Intents does not know the address the funds go to: do not sign')
    return unchecked('NEAR Intents did not respond')
  }
  const qr = r?.quoteResponse?.quoteRequest
  const qq = r?.quoteResponse?.quote
  if (!qr || !qq) return unchecked('NEAR Intents responded without an order')
  if (qq.depositAddress !== dep.owner) return block('near-deposit', 'NEAR Intents has this deposit address under a different order')
  if (qr.recipientType !== 'DESTINATION_CHAIN' || !sameEvm(qr.recipient, want.toAddress)) return block('receiver', `NEAR Intents would send the funds to someone else's address ${short(String(qr.recipient || '?'))}`)
  if (qr.refundTo !== want.fromAddress) return block('refund', `If the bridge fails, NEAR Intents would refund the funds to someone else's address ${short(String(qr.refundTo || '?'))}`)
  if (!/^\d+$/.test(String(qq.amountIn)) || BigInt(qq.amountIn) !== dep.amount) return block('near-amount', 'The amount in the transaction does not match the NEAR Intents order')
  if (!/^\d+$/.test(String(qq.minAmountOut)) || BigInt(qq.minAmountOut) < q.toAmountMin) return block('near-min', 'NEAR Intents promises less than the minimum in the quote')
  const deadline = Date.parse(String(qr.deadline || qq.deadline || ''))
  if (Number.isFinite(deadline) && deadline < Date.now() + 60_000) return block('near-late', 'The NEAR Intents order is about to expire: refresh the quote')
  return { flags: [{ level: 'info', code: 'lifi-near-ok', message: `NEAR Intents confirmed the order: the recipient is your address ${short(want.toAddress)}, and a failed transfer is refunded to this wallet` }], receiver: 'bridge' }
}

/**
 * The simulation must agree with the quote: of tokens only the one being swapped leaves, and no more than quoted;
 * SOL leaves only as the amount (a swap from SOL), fees LI.FI marks as paid on top, and rent of new accounts up to
 * SOL_RENT_CAP. A route never needs to give anyone a right to spend the wallet's tokens. A mismatch is a block.
 */
export function checkSolSwapSimulation(q: SwapQuote, an: Pick<SolAnalysis, 'solDelta' | 'tokens' | 'flags' | 'error'>): Flag[] {
  if (an.error) return [] // analyzeSolana has already blocked it
  const flags: Flag[] = []
  const block = (code: string, message: string) => flags.push({ level: 'block', code: 'lifi-' + code, message })
  for (const f of an.flags) if (f.code === 'approve' || f.code === 'delegate') block('sim-approve', 'The transaction lets someone spend your tokens: a bridge does not need that')
  const fromSol = q.fromToken.address === LIFI_SOL
  const solOut = an.solDelta < 0n ? -an.solDelta : 0n
  const solMax = (fromSol ? q.fromAmount : 0n) + q.extraNative + SOL_RENT_CAP
  if (solOut > solMax) block('sim-more', `Simulation: ${formatUnits(solOut, 9)} SOL leaves the wallet, but the quote allows at most ${formatUnits(solMax, 9)}`)
  let left = fromSol ? solOut : 0n
  for (const t of an.tokens) {
    if (t.delta >= 0n) continue
    if (!fromSol && t.mint === q.fromToken.address) left += -t.delta
    else block('sim-extra', `Simulation: another ${formatUnits(-t.delta, t.decimals)} of token ${short(t.mint)} leaves the wallet`)
  }
  if (!fromSol && left > q.fromAmount) block('sim-more', `Simulation: ${formatUnits(left, q.fromToken.decimals)} ${q.fromToken.symbol} leaves the wallet, but the quote says ${formatUnits(q.fromAmount, q.fromToken.decimals)}`)
  if (left === 0n) block('sim-none', 'The simulation does not show the tokens leaving: blind signing is not allowed')
  return flags
}

/** Names of the programs the transaction calls, for the preview. */
export const programsOf = (m: DecodedMessage) => [...new Set(m.instructions.map((i) => LIFI_SOL_PROGRAMS[i.programId] || short(i.programId)))].filter((n) => n !== 'Compute Budget')
