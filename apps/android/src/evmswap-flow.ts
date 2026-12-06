// LI.FI swaps and bridges on Android, without the screens: form quotes, the step previews in the shared pending list
// (exact approval, then the swap; from Solana a single Solana transaction), signing after the fingerprint, the
// journal and bridge statuses. With `card` (a CardRecipient from a saved card, src/card-ui.tsx) the money goes to
// the card's deposit address instead of this wallet: core's swapRequest refuses any other receiver.
import { cardNet, cardTitle, confirmSol, EvmSendUnknownError, evmChain, evmUi, formatUnits, parseUnits, sendSolKnown, signAndSendEvm, solSign, waitEvm, type CardRecipient, type EvmAnalysis, type EvmTx } from '@qwallet/core'
import { planSolSwap, planSwap, quoteView, sendSolSwap, watchBridges, type QuoteView, type SolSwapPlan, type SwapPlan } from '@qwallet/core/evm/swapflow'
import type { SwapToken } from '@qwallet/core/evm/swapTokens'
import { signRefusal } from '@qwallet/core'
import { rememberReceived } from './tokens'
import { activeRow, addPending, checkCardAddress, customRpc, journal, journalSet, levelOf, load, netLabel, rpcNote, solChanges, solExplorer, solRpc, withKeys, type JournalEntry, type Level, type Preview, type Store } from './wallet'

export const trim = (ui: string) => (ui.includes('.') ? ui.replace(/(\.\d{0,6})\d*$/, '$1').replace(/0+$/, '').replace(/\.$/, '') : ui)
const rid = () => Math.random().toString(36).slice(2) + Date.now().toString(36)
/** Transactions of the swap steps by preview id: the form waits for an approval to land before the next step. */
export const sent = new Map<string, { chainId: number; hash: `0x${string}` }>()

export type { QuoteView }
async function input(s: Store, from: SwapToken, to: SwapToken, amount: string, slippage: number, card?: CardRecipient) {
  if (!s.settings.mainnet) throw new Error('Swaps only work on mainnet')
  if (!(slippage > 0 && slippage <= 0.5)) throw new Error('Invalid slippage')
  // a missing address (a Solana-only key has no EVM one) is refused by swapRequest with its own words
  return { from, to, amount: parseUnits(amount, from.decimals), evm: (s.evm || '') as `0x${string}` | '', sol: s.sol, slippage, apiKey: s.settings.lifiKey, card }
}
export const quoteEvm = async (s: Store, from: SwapToken, to: SwapToken, amount: string, slippage: number, card?: CardRecipient): Promise<QuoteView> => quoteView(await input(s, from, to, amount, slippage, card))

/** A card top-up's preview: the card as the receiver, and the poisoning checks of its address. */
async function toCard(s: Store, preview: Preview, card: CardRecipient | undefined, swap: boolean) {
  if (!card || !swap) return
  preview.title = `Card top-up ${card.provider}`
  preview.to = { address: card.address, label: card.label }
  const v = await checkCardAddress(s, cardNet(card.net).family, card.address, { cardId: card.cardId, net: card.net, coin: card.coin })
  if (v.level !== 'ok') preview.flags.unshift({ level: v.level as Level, message: v.message })
  preview.level = levelOf(preview.flags)
}
/** The history entry of a top-up: «Card top-up KAST», what went where, the dollars that arrive. */
const cardEntry = (e: JournalEntry, card: CardRecipient | undefined, usd: number): JournalEntry =>
  card ? { ...e, kind: 'card', title: cardTitle(card.provider), flow: e.title, to: cardNet(card.net).family === e.chain ? card.address : undefined, card: { id: card.cardId, name: card.cardName, provider: card.provider, net: card.net, coin: card.coin, usd } } : e

/** The next step as a preview in the shared pending list; a blocked one has nothing to sign and is not added. */
export async function prepareEvm(s: Store, from: SwapToken, to: SwapToken, amount: string, slippage: number, card?: CardRecipient): Promise<{ step: 'approve' | 'swap'; preview: Preview }> {
  const refusal = signRefusal(activeRow(s), from.chain === 'solana' ? 'solana' : 'evm') // a watched wallet, or a key of the other family
  if (refusal) throw new Error(refusal)
  if (from.chain === 'solana') return { step: 'swap', preview: await prepareSol(s, from, to, amount, slippage, card) }
  const plan = await planSwap(await input(s, from, to, amount, slippage, card))
  const flags = plan.flags.map(({ level, message }) => ({ level, message }))
  const preview: Preview = { id: rid(), kind: 'swap', title: plan.title, network: plan.network, changes: plan.changes, flags, level: levelOf(flags), details: plan.details, expiresAt: plan.expiresAt }
  await toCard(s, preview, card, plan.step === 'swap')
  // a blocked preview with a transaction stays in the list: confirm() refuses it as blocked
  if (!plan.tx || !plan.analysis) return { step: plan.step, preview: { ...preview, level: 'block' } }
  const tx = plan.tx
  const an = plan.analysis
  preview.fee = `up to ${trim(evmUi(an.feeWei, 18))} ${evmChain(tx.chainId)?.native || 'ETH'}`
  const what = `${amount} ${from.symbol}`
  const usd = Number(formatUnits(plan.quote.toAmount, plan.quote.toToken.decimals))
  addPending(preview, () => withKeys(plan.step === 'approve' ? `Approve ${what} for ${card ? 'a card top-up' : 'a swap'}` : card ? `Top up card with ${what}` : `Swap ${what}`, (k) => run(preview.id, k.evm.key, k.account, tx, an, plan, plan.step === 'swap' ? card : undefined, usd)))
  return { step: plan.step, preview }
}

/** A swap from Solana: LI.FI's Solana transaction, simulated, in the shared pending list; a blocked one has nothing to sign. */
async function prepareSol(s: Store, from: SwapToken, to: SwapToken, amount: string, slippage: number, card?: CardRecipient): Promise<Preview> {
  const st = s.settings
  const rpc = solRpc(st)
  const plan = await planSolSwap(await input(s, from, to, amount, slippage, card), rpc)
  const flags: Preview['flags'] = plan.flags.map(({ level, message }) => ({ level, message }))
  const host = customRpc(st, 'solana')
  if (host) flags.push(rpcNote(host))
  const preview: Preview = { id: rid(), kind: 'swap', title: plan.title, network: plan.network, changes: [], flags, level: levelOf(flags), details: plan.details, rpc: host, expiresAt: plan.expiresAt }
  await toCard(s, preview, card, true)
  if (!plan.message || !plan.analysis || preview.level === 'block') return { ...preview, level: 'block' }
  const an = plan.analysis
  const message = plan.message
  preview.changes = await solChanges(st, an)
  preview.fee = formatUnits(an.fee, 9) + ' SOL'
  const usd = Number(formatUnits(plan.quote.toAmount, plan.quote.toToken.decimals))
  addPending(preview, () => withKeys(card ? `Top up card with ${amount} ${from.symbol}` : `Send ${amount} ${from.symbol} to ${plan.bridge.toNetwork}`, (k) => runSol(preview.id, k.sol.key, k.account, message, plan, st, card, usd)))
  return preview
}

/**
 * Signs and sends the Solana side, then journals it with the bridge: "in transit" after the Solana transaction lands,
 * until LI.FI reports the arrival (watchBridges). A Solana failure or an expired blockhash ends it at once.
 */
async function runSol(id: string, key: Uint8Array, account: number, message: Uint8Array, plan: SolSwapPlan, st: Store['settings'], card: CardRecipient | undefined, usd: number): Promise<JournalEntry> {
  const rpc = solRpc(st)
  await rememberReceived(plan.receive)
  const r = await sendSolSwap(rpc, message, (m) => solSign(m, key), sendSolKnown)
  const e = cardEntry({ id, t: Date.now(), account, kind: 'swap', chain: 'solana', assets: plan.journal.assets, network: netLabel(st), title: plan.journal.title, status: 'sent', hash: r.signature, explorer: solExplorer(st, r.signature), bridge: plan.bridge }, card, usd)
  await journal(e)
  void confirmSol(rpc, r.wire, r.signature, r.lastValidBlockHeight).then(
    (c) => (c.status === 'confirmed' ? kickBridges() : journalSet(id, { status: c.status, error: c.error })),
    () => undefined
  )
  return e
}

async function run(id: string, key: Uint8Array, account: number, tx: EvmTx, an: EvmAnalysis, plan: SwapPlan, card: CardRecipient | undefined, usd: number): Promise<JournalEntry> {
  const c = evmChain(tx.chainId)!
  const bridge = plan.step === 'swap' ? plan.bridge : undefined
  const entry = (hash: string, error?: string): JournalEntry => cardEntry({ id, t: Date.now(), account, kind: 'swap', chain: 'evm', assets: plan.journal.assets, network: c.name, title: plan.journal.title, status: 'sent', hash, explorer: c.explorer ? `${c.explorer}/tx/${hash}` : undefined, error, bridge }, card, usd)
  const watch = (hash: `0x${string}`) =>
    void waitEvm(tx.chainId, hash).then(
      // a bridge stays "in transit" after its first transaction: LI.FI's status decides
      (st) => (st === 'failed' || !bridge ? journalSet(id, { status: st, error: undefined }) : kickBridges()),
      () => undefined
    )
  // the token it brings is read from now on, even where no explorer finds it (BNB Chain)
  if (plan.step === 'swap') await rememberReceived(plan.receive)
  let hash: `0x${string}`
  try {
    hash = await signAndSendEvm(key, tx, an)
  } catch (e) {
    // the answer was lost: the transaction may land, so it is recorded and watched (a retry would pay twice)
    if (e instanceof EvmSendUnknownError) {
      await journal(entry(e.hash, 'The network reply was lost: check the explorer'))
      sent.set(id, { chainId: tx.chainId, hash: e.hash })
      watch(e.hash)
    }
    throw e
  }
  sent.set(id, { chainId: tx.chainId, hash })
  const e = entry(hash)
  await journal(e)
  watch(hash)
  return e
}

/** The approval of the previous step landed (or not): the next quote is built only after it is in a block. */
export async function waitApproval(id: string) {
  const tx = sent.get(id)
  if (!tx) throw new Error('The approval transaction was not found: start the swap again')
  return waitEvm(tx.chainId, tx.hash)
}
/** Polls LI.FI for the bridge transfers still "in transit" (one loop at a time). */
export function kickBridges() {
  void load().then((s) => watchBridges({ open: async () => (await load()).journal.filter((j) => j.bridge && j.status === 'sent'), patch: (id, p) => journalSet(id, p), apiKey: s.settings.lifiKey }))
}
