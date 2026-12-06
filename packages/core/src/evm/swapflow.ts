// One swap or bridge through LI.FI, step by step, for both apps. From an EVM network: a fresh quote, its checks,
// then either the approval it still needs (exact amount, own step) or the swap itself, simulated with analyzeEvm
// and compared with the quote. From Solana to an EVM network: the quote, the checks of its Solana transaction
// (lifiSolana.ts), the receiver asked of the bridge where it can be, then analyzeSolana and the same comparison.
// The apps turn a plan into their preview, sign it with their own key rules and journal it.
import { erc20Abi, formatUnits } from 'viem'
import { toB64 } from '../bytes'
import type { Rpc } from '../rpc'
import { analyzeSolana, type Flag, type SolAnalysis } from '../sol/analyze'
import { b58, serializeTransaction, withBlockhash, type Bytes } from '../sol/tx'
import { evmChain } from './chains'
import { approvalStep, checkSwapSimulation, LIFI_DIAMOND, LIFI_SOLANA, lifiCheckedQuote, lifiStatus, quoteDetails, type BridgeStatus, type SwapQuote, type SwapRequest } from './lifi'
import { checkNearDeposit, checkSolSwapSimulation, LIFI_INTENTS_PROGRAM, programsOf, readSvmTx, type ReceiverCheck } from './lifiSolana'
import { analyzeEvm, client, type EvmAnalysis, type EvmTx } from './ops'
import { isEvmAddress, lifiChainOf, lifiTokenOf, type SwapToken } from './swapTokens'
import type { KnownToken } from './tokens'
import { cardLifiChain, cardNet, cardToken, depositProblem, isCardRecipient, type CardRecipient } from '../card'

/** How long a swap preview stays valid: after that the quote is fetched and shown again, never signed as it was. */
export const SWAP_QUOTE_TTL = 45_000

export interface PlanChange {
  symbol: string
  /** signed, token units */
  amount: string
  usd?: number
  icon?: string
}
export interface SwapPlan {
  step: 'approve' | 'swap'
  quote: SwapQuote
  /** missing when the quote itself was blocked: there is nothing to sign */
  tx?: EvmTx
  analysis?: EvmAnalysis
  flags: Flag[]
  changes: PlanChange[]
  details: { label: string; value: string }[]
  title: string
  network: string
  chainId: number
  /** for the history: what it says and the two coins it shows */
  journal: { title: string; assets: { symbol: string; icon?: string; chain: 'solana' | 'evm'; chainId?: number }[] }
  /** set on a cross-network swap: what the status check needs */
  bridge?: BridgeRef
  /** the token this wallet receives, for its known tokens (rememberToken); missing for a coin or a card top-up */
  receive?: Received
  expiresAt: number
}
/** A token a swap or bridge brings to this wallet's own EVM address. */
export interface Received {
  owner: `0x${string}`
  token: KnownToken
}
/**
 * The ERC-20 token `i.to` lands at this wallet's EVM address: it becomes a known token there once the swap is
 * signed, so the balance list reads it even where no explorer finds it. Not for a network's coin, Solana, or a card.
 */
export function receivedToken(i: Pick<PlanInput, 'to' | 'evm' | 'card'>, quoted?: { address: string; decimals: number; symbol?: string; logoURI?: string }): Received | undefined {
  const t = i.to
  if (i.card !== undefined || t.chain !== 'evm' || t.chainId === undefined || !i.evm || !isEvmAddress(i.evm) || !isEvmAddress(t.id)) return undefined
  // LI.FI's own decimals when its quote is for this very token
  const same = quoted && quoted.address.toLowerCase() === t.id.toLowerCase()
  return { owner: i.evm, token: { chainId: t.chainId, address: t.id as `0x${string}`, symbol: t.symbol, decimals: same ? quoted.decimals : t.decimals, icon: t.icon ?? (same ? quoted.logoURI : undefined) } }
}
export interface BridgeRef {
  tool: string
  fromChain: number
  toChain: number
  toNetwork: string
}

export const networkName = (lifiChain: number) => (lifiChain === LIFI_SOLANA ? 'Solana' : evmChain(lifiChain)?.name || `network ${lifiChain}`)
const trim = (ui: string) => (ui.includes('.') ? ui.replace(/(\.\d{0,6})\d*$/, '$1').replace(/0+$/, '').replace(/\.$/, '') : ui)

export async function allowanceOf(chainId: number, token: `0x${string}`, owner: `0x${string}`, spender: `0x${string}`): Promise<bigint> {
  try {
    return (await client(chainId).readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [owner, spender] })) as bigint
  } catch {
    throw new Error('Could not read the current token approval: the network did not respond, try again')
  }
}

export interface PlanInput {
  from: SwapToken
  to: SwapToken
  amount: bigint
  /** the wallet's EVM address; empty for a wallet without one (an imported Solana key) */
  evm: `0x${string}` | ''
  /** the wallet's Solana address: the sender from Solana, the receiver of a bridge to Solana */
  sol?: string
  slippage: number
  apiKey?: string
  now?: number
  /**
   * A top-up of a saved card: the money goes to its deposit address instead of this wallet. Only an object made by
   * cardRecipient() (card.ts) is taken, and only for the very network and coin of that deposit.
   */
  card?: CardRecipient
}

/**
 * The receiver of a card top-up, checked: made by cardRecipient(), and `to` is exactly the coin and network the
 * deposit address is for. Anything else throws: no other address ever replaces the wallet's own.
 */
function cardReceiver(i: PlanInput): string {
  const r = i.card
  if (!isCardRecipient(r)) throw new Error('Unknown recipient: swaps and bridges send funds only to this wallet or to your saved card address')
  const want = cardToken(r.net, r.coin)
  const dest = cardLifiChain(r.net)
  if (!want || dest === null || lifiChainOf(i.to) !== dest || (want.chainId ?? undefined) !== (i.to.chainId ?? undefined) || lifiTokenOf(i.to).toLowerCase() !== want.id.toLowerCase()) throw new Error(`This card address is for ${r.coin} on ${cardNet(r.net).name}: do not send another coin or network to it`)
  if (depositProblem(r.net, r.address)) throw new Error('The card address is not valid')
  return r.address
}

/** The request LI.FI gets for a swap between two wallet tokens. */
export function swapRequest(i: PlanInput): SwapRequest {
  if (i.card !== undefined) {
    const to = cardReceiver(i)
    // the card's address takes the receiver's slot: from Solana the EVM one, from an EVM network into Solana the Solana one
    const base = swapRequest({ ...i, card: undefined, evm: i.from.chain === 'solana' ? (to as `0x${string}`) : i.evm, sol: i.from.chain === 'evm' && i.to.chain === 'solana' ? to : i.sol })
    return { ...base, toAddress: to }
  }
  if (i.from.chain === 'solana') {
    // Solana to Solana is Jupiter's; to an EVM network the receiver is only ever this wallet's own EVM address
    if (i.to.chain !== 'evm') throw new Error('Swaps within Solana go through Jupiter')
    if (!i.sol) throw new Error('No Solana address')
    if (!i.evm) throw new Error('This wallet has no EVM address: it cannot receive on an EVM network')
    return { fromChain: LIFI_SOLANA, toChain: lifiChainOf(i.to), fromToken: lifiTokenOf(i.from), toToken: lifiTokenOf(i.to), fromAmount: i.amount, fromAddress: i.sol, toAddress: i.evm, slippage: i.slippage }
  }
  if (!i.evm) throw new Error('No EVM address')
  if (i.to.chain === 'solana' && !i.sol) throw new Error('No Solana address to receive to')
  const want: SwapRequest = { fromChain: lifiChainOf(i.from), toChain: lifiChainOf(i.to), fromToken: lifiTokenOf(i.from), toToken: lifiTokenOf(i.to), fromAmount: i.amount, fromAddress: i.evm, toAddress: i.to.chain === 'solana' ? i.sol! : i.evm, slippage: i.slippage }
  // a swap is someone else's transaction: where the node cannot simulate it (Avalanche) the wallet does not sign it
  if (evmChain(want.fromChain)?.noSimulate) throw new Error(`On ${networkName(want.fromChain)} the wallet cannot show the swap result in advance, so it does not sign it`)
  return want
}

/** What the form shows under the two amounts; `blocked` when the route LI.FI offers does not pass the checks. */
export interface QuoteView {
  out: string
  min: string
  toolName: string
  crossChain: boolean
  durationSec: number
  gasUsd: number
  feeUsd: number
  fromUsd?: number
  toUsd?: number
  toNetwork: string
  blocked?: string
}
export async function quoteView(i: PlanInput): Promise<QuoteView> {
  const want = swapRequest(i)
  const { quote: q, flags } = await lifiCheckedQuote(want, { apiKey: i.apiKey })
  const ui = (v: bigint) => trim(formatUnits(v, q.toToken.decimals))
  return { out: ui(q.toAmount), min: ui(q.toAmountMin), toolName: q.toolName, crossChain: q.crossChain, durationSec: q.durationSec, gasUsd: q.gasUsd, feeUsd: q.feeUsd, fromUsd: q.fromUsd, toUsd: q.toUsd, toNetwork: networkName(want.toChain), blocked: flags.find((f) => f.level === 'block')?.message }
}

/**
 * The next step of a swap: a fresh quote and its checks; then the approval if the allowance is short, else the
 * swap simulated and compared with the quote. Call it again after an approval lands: it reads the allowance anew.
 */
export async function planSwap(i: PlanInput): Promise<SwapPlan> {
  const now = i.now ?? Date.now()
  if (i.from.chain !== 'evm') throw new Error('Swaps from Solana are prepared by planSolSwap')
  const want = swapRequest(i)
  const { quote: q, flags } = await lifiCheckedQuote(want, { apiKey: i.apiKey })
  const chainId = want.fromChain
  const network = networkName(chainId)
  const toNetwork = networkName(want.toChain)
  const toUi = (v: bigint) => trim(formatUnits(v, q.toToken.decimals))
  const fromUi = trim(formatUnits(q.fromAmount, q.fromToken.decimals))
  const toSym = i.to.symbol
  const bridge: BridgeRef | undefined = q.crossChain ? { tool: q.tool, fromChain: want.fromChain, toChain: want.toChain, toNetwork } : undefined
  const assets = [
    { symbol: i.from.symbol, icon: i.from.icon, chain: i.from.chain, chainId: i.from.chainId },
    { symbol: i.to.symbol, icon: i.to.icon, chain: i.to.chain, chainId: i.to.chainId }
  ]
  const base = { quote: q, flags, network, chainId, bridge, receive: receivedToken(i, q.toToken), expiresAt: now + SWAP_QUOTE_TTL, details: quoteDetails(q, toNetwork) }
  const swapTitle = `${fromUi} ${i.from.symbol} to ${q.crossChain ? '≈' : ''}${toUi(q.toAmount)} ${toSym}${q.crossChain ? ` (${toNetwork})` : ''}`
  if (flags.some((f) => f.level === 'block') || q.tx?.kind !== 'evm')
    return { ...base, step: 'swap', changes: [], title: q.crossChain ? 'Transfer to another network' : 'Swap', journal: { title: swapTitle, assets } }

  if (i.from.id !== 'native') {
    const token = i.from.id as `0x${string}`
    const owner = want.fromAddress as `0x${string}`
    const spender = LIFI_DIAMOND[chainId]
    const step = approvalStep(chainId, owner, token, q.fromAmount, await allowanceOf(chainId, token, owner, spender))
    if (step) {
      const an = await analyzeEvm(step.tx)
      const what = step.reset ? `reset the old ${i.from.symbol} approval to 0 (this token does not allow a new one otherwise)` : `exactly ${fromUi} ${i.from.symbol}, for this swap`
      return {
        ...base,
        step: 'approve',
        tx: step.tx,
        analysis: an,
        expiresAt: now + 90_000,
        flags: [...an.flags, { level: 'info', code: 'lifi-approve', message: `Step 1 of 2: approval for the LI.FI contract to spend ${what}. The wallet never gives unlimited approvals. The swap is the next step` }],
        changes: [],
        details: [
          { label: 'Approved spender', value: `LI.FI ${spender}` },
          { label: 'Amount', value: step.reset ? '0 (reset)' : `${fromUi} ${i.from.symbol}` },
          { label: 'For swap', value: swapTitle }
        ],
        title: 'Approval for swap',
        journal: { title: step.reset ? `Reset ${i.from.symbol} approval for LI.FI` : `Approval for ${fromUi} ${i.from.symbol} for LI.FI`, assets: [assets[0]] }
      }
    }
  }

  const t = q.tx
  const tx: EvmTx = { chainId, from: want.fromAddress as `0x${string}`, to: t.to, value: t.value, data: t.data }
  const an = await analyzeEvm(tx)
  // to a card the coins of a same-network swap land at its deposit address (checked in the calldata), not here
  flags.push(...an.flags, ...checkSwapSimulation(q, an, { elsewhere: !!i.card }))
  const price = (c: { token: string }) => {
    const k = c.token === 'native' ? '0x0000000000000000000000000000000000000000' : c.token.toLowerCase()
    return q.fromToken.address.toLowerCase() === k ? q.fromToken.priceUSD : !q.crossChain && q.toToken.address.toLowerCase() === k ? q.toToken.priceUSD : undefined
  }
  const changes = an.changes.map((c) => {
    const ui = formatUnits(c.delta, c.decimals)
    const p = price(c)
    const mine = c.delta < 0n ? i.from : i.to
    return { symbol: c.symbol, amount: (c.delta > 0n ? '+' : '') + ui, usd: p ? Number(ui) * p : undefined, icon: mine.symbol === c.symbol ? mine.icon : undefined }
  })
  if (q.crossChain) flags.push({ level: 'info', code: 'lifi-bridge', message: `The funds arrive on ${toNetwork} in a separate ${q.toolName} bridge transaction. The history shows the transfer as "in transit" until the bridge confirms delivery` })
  return { ...base, step: 'swap', tx, analysis: an, flags, changes, title: q.crossChain ? `Transfer to ${toNetwork}` : 'Swap', journal: { title: swapTitle, assets } }
}

/* ---------------- bridge status in the history ---------------- */
export interface JournalPatch {
  status?: 'confirmed' | 'failed'
  error?: string
  dest?: { hash: string; explorer?: string }
}
/* ---------------- from Solana to an EVM network ---------------- */
export interface SolSwapPlan {
  quote: SwapQuote
  /** LI.FI's message as checked and simulated; missing when the quote itself was blocked: nothing to sign */
  message?: Bytes
  analysis?: SolAnalysis
  flags: Flag[]
  details: { label: string; value: string }[]
  /** programs the transaction calls, by name */
  programs: string[]
  title: string
  network: string
  journal: SwapPlan['journal']
  bridge: BridgeRef
  receive?: Received
  receiver: ReceiverCheck
  expiresAt: number
}

/**
 * A swap from Solana into an EVM network: a fresh LI.FI quote and the checks of its Solana transaction; the
 * receiver read from the order (LI.FI Intents) or asked of the bridge itself (NEAR Intents), otherwise it is only
 * the bridge's promise; then analyzeSolana and the comparison with the quote. The apps show the plan in the usual
 * preview and sign `message` with sendSolSwap.
 */
export async function planSolSwap(i: PlanInput, rpc: Rpc): Promise<SolSwapPlan> {
  const now = i.now ?? Date.now()
  const want = swapRequest(i)
  if (want.fromChain !== LIFI_SOLANA) throw new Error('Swaps from an EVM network are prepared by planSwap')
  const { quote: q, flags } = await lifiCheckedQuote(want, { apiKey: i.apiKey })
  const toNetwork = networkName(want.toChain)
  const who = i.card ? i.card.label.toLowerCase() : 'this wallet'
  const toUi = (v: bigint) => trim(formatUnits(v, q.toToken.decimals))
  const fromUi = trim(formatUnits(q.fromAmount, q.fromToken.decimals))
  const bridge: BridgeRef = { tool: q.tool, fromChain: LIFI_SOLANA, toChain: want.toChain, toNetwork }
  const assets = [
    { symbol: i.from.symbol, icon: i.from.icon, chain: i.from.chain, chainId: i.from.chainId },
    { symbol: i.to.symbol, icon: i.to.icon, chain: i.to.chain, chainId: i.to.chainId }
  ]
  const journal = { title: `${fromUi} ${i.from.symbol} to ≈${toUi(q.toAmount)} ${i.to.symbol} (${toNetwork})`, assets }
  const route = q.tx?.kind === 'svm' ? readSvmTx(q.tx.data) : null
  const base = { quote: q, network: 'Solana', title: `Transfer to ${toNetwork}`, journal, bridge, receive: receivedToken(i, q.toToken), expiresAt: now + SWAP_QUOTE_TTL, programs: route ? programsOf(route.m) : [] }
  if (flags.some((f) => f.level === 'block') || !route) return { ...base, flags, details: quoteDetails(q, toNetwork, undefined, who), receiver: 'promise' }

  let receiver: ReceiverCheck = 'promise'
  if (route.m.instructions.some((x) => x.programId === LIFI_INTENTS_PROGRAM)) {
    receiver = 'order' // checkSvmTx has read the receiver from the order
    flags.push({ level: 'info', code: 'lifi-order-ok', message: `Recipient in the LI.FI Intents order: ${i.card ? i.card.label.toLowerCase() + ', address' : 'your address'} ${want.toAddress.slice(0, 6)}…${want.toAddress.slice(-4)} on ${toNetwork}` })
  } else if (q.tool === 'near') {
    const r = await checkNearDeposit(route.m, q, want)
    receiver = r.receiver
    flags.push(...r.flags)
  } else flags.push({ level: 'warn', code: 'lifi-promise', message: `The Solana transaction does not contain the recipient address on ${toNetwork}: the ${q.toolName} bridge vouches for it. The wallet only checked what leaves Solana` })
  if (flags.some((f) => f.level === 'block')) return { ...base, flags, details: quoteDetails(q, toNetwork, receiver, who), receiver }

  const an = await analyzeSolana(rpc, want.fromAddress, route.message)
  flags.push(...an.flags, ...checkSolSwapSimulation(q, an))
  flags.push({ level: 'info', code: 'lifi-bridge', message: `The funds arrive on ${toNetwork} in a separate ${q.toolName} bridge transaction. The history shows the transfer as "in transit" until the bridge confirms delivery` })
  return { ...base, message: route.message, analysis: an, flags, details: [...quoteDetails(q, toNetwork, receiver, who), { label: 'Programs', value: base.programs.join(', ') }], receiver }
}

/**
 * Signs LI.FI's Solana message with this wallet's key and sends it. The wallet is its only signer (checked before),
 * so the blockhash LI.FI put in a while ago is replaced with a fresh one first: a preview may stay open for 45 s
 * and the old blockhash would run out. `send` is the apps' sendSolKnown: a lost answer is not a failure, and
 * confirmSol re-sends the same bytes until the transaction lands or `lastValidBlockHeight` passes.
 */
export async function sendSolSwap(rpc: Rpc, message: Bytes, sign: (msg: Bytes) => Bytes, send: (rpc: Rpc, wire: string, signature: string) => Promise<unknown>): Promise<{ signature: string; wire: string; lastValidBlockHeight: number }> {
  const bh = (await rpc<any>('getLatestBlockhash', [{ commitment: 'confirmed' }]))?.value
  if (!bh?.blockhash) throw new Error('The network did not return a recent block, try again')
  const msg = withBlockhash(message, bh.blockhash)
  const sig = sign(msg)
  const wire = toB64(serializeTransaction([sig], msg))
  const signature = b58.encode(sig)
  await send(rpc, wire, signature)
  return { signature, wire, lastValidBlockHeight: Number(bh.lastValidBlockHeight) || 0 }
}

const destExplorer = (chain: number, hash: string) => (chain === LIFI_SOLANA ? `https://solscan.io/tx/${hash}` : evmChain(chain)?.explorer ? `${evmChain(chain)!.explorer}/tx/${hash}` : undefined)
/** What a LI.FI status means for the history entry; nothing while it is on the way and no receiving tx is known. */
export function bridgePatch(s: BridgeStatus, toChain: number): JournalPatch | null {
  const dest = s.receiving ? { hash: s.receiving.hash, explorer: s.receiving.link || destExplorer(toChain, s.receiving.hash) } : undefined
  if (s.state === 'done') return { status: 'confirmed', dest }
  if (s.state === 'partial') return { status: 'confirmed', dest, error: `The bridge delivered a different token${s.receiving?.symbol ? ` (${s.receiving.symbol})` : ''}` }
  if (s.state === 'refunded') return { status: 'failed', dest, error: 'The bridge refunded the funds to the source network' }
  if (s.state === 'failed') return { status: 'failed', dest, error: 'The bridge did not deliver the transfer' }
  return dest ? { dest } : null
}

export interface BridgeEntry {
  id: string
  t: number
  status: string
  hash?: string
  bridge?: BridgeRef
  dest?: { hash: string }
}
let watching = false
/**
 * Polls LI.FI for every bridge transfer still "in transit" and patches its history entry, every 10 s while any is open
 * (at most ~40 minutes per run; the apps start it again when the wallet opens). Entries older than three days are
 * left to the explorer link.
 */
export async function watchBridges(o: { open: () => Promise<BridgeEntry[]>; patch: (id: string, p: JournalPatch) => Promise<void>; apiKey?: string; sleep?: (ms: number) => Promise<void> }) {
  if (watching) return
  watching = true
  const sleep = o.sleep || ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  try {
    for (let round = 0; round < 240; round++) {
      const open = (await o.open()).filter((j) => j.status === 'sent' && j.hash && j.bridge && Date.now() - j.t < 3 * 86_400_000)
      if (!open.length) return
      let closed = 0
      for (const j of open) {
        const s = await lifiStatus({ txHash: j.hash!, fromChain: j.bridge!.fromChain, toChain: j.bridge!.toChain, bridge: j.bridge!.tool }, { apiKey: o.apiKey }).catch(() => null)
        const p = s && bridgePatch(s, j.bridge!.toChain)
        if (p && (p.status || p.dest?.hash !== j.dest?.hash)) await o.patch(j.id, p)
        if (p?.status) closed++
      }
      // all of them ended this round: look again at once (a transfer journalled meanwhile is not left waiting)
      if (closed < open.length) await sleep(10_000)
    }
  } finally {
    watching = false
  }
}

