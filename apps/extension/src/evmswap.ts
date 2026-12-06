// Background side of LI.FI swaps and bridges: form quotes, the step previews (approval, then the swap; from Solana a
// single Solana transaction), signing through the usual confirm path, and the history of bridge transfers.
// background.ts hands in its own helpers, so the password rules, limits, node notes and the journal stay exactly the
// ones every other operation uses.
import { confirmSol, EvmSendUnknownError, evmChain, evmUi, formatUnits, parseUnits, rememberToken, sendSolKnown, signAndSendEvm, solSign, waitEvm, type EvmAnalysis, type EvmTx, type Keys, type KnownTokens, type Rpc, type SolAnalysis } from '@qwallet/core'
import { lifiToken } from '@qwallet/core/evm/lifi'
import { searchSwapTokens } from '@qwallet/core/evm/swapSearch'
import { planSolSwap, planSwap, quoteView, sendSolSwap, watchBridges, type Received, type SolSwapPlan, type SwapPlan } from '@qwallet/core/evm/swapflow'
import type { SwapToken } from '@qwallet/core/evm/swapTokens'
import { NET_LABEL, type Change, type JournalEntry, type Level, type Preview, type Settings } from './shared'

export interface SwapHost {
  needKeys(): Promise<Keys>
  settings(): Promise<Settings>
  get<T>(k: string, d: T): Promise<T>
  set(k: string, v: unknown): Promise<void>
  journalAdd(e: JournalEntry): Promise<void>
  journalUpdate(id: string, patch: Partial<JournalEntry>): Promise<void>
  addPending(preview: Preview, run: () => Promise<unknown>): void
  /** takes an own swap preview off the pending list; false when it is gone (being signed, signed or rejected) */
  dropPending(id: string): boolean
  evmPassword(an: EvmAnalysis): Promise<Pick<Preview, 'needPassword' | 'passwordReason'>>
  markRpc(s: Settings, p: Preview): Preview
  /** the Solana side, for a swap from Solana: the node, the changes with token names, the limit rule */
  solRpc(): Promise<Rpc>
  solChanges(an: SolAnalysis): Promise<Change[]>
  solPassword(an: SolAnalysis): Promise<Pick<Preview, 'needPassword' | 'passwordReason'>>
  solExplorer(s: Settings, sig: string): string
}

/** What the form shows under the two amounts (plain values: it crosses the message channel). */
export type { QuoteView } from '@qwallet/core/evm/swapflow'

const SLIPPAGE_KEY = 'swap:slippage'
export const DEFAULT_SLIPPAGE = 0.005
/** Transactions of the swap steps by preview id: the form waits for an approval to land before the next step. */
const sent = new Map<string, { chainId: number; hash: `0x${string}` }>()

const trimUi = (ui: string) => (ui.includes('.') ? ui.replace(/(\.\d{0,6})\d*$/, '$1').replace(/0+$/, '').replace(/\.$/, '') : ui)
const levelOf = (flags: { level: Level }[]): Level => (flags.some((f) => f.level === 'block') ? 'block' : flags.some((f) => f.level === 'warn') ? 'warn' : 'ok')

async function input(m: any, h: SwapHost) {
  const s = await h.settings()
  if (!s.mainnet) throw new Error('Swaps work only on mainnet')
  const k = await h.needKeys()
  const from = m.from as SwapToken
  const to = m.to as SwapToken
  const slippage = Number(m.slippage)
  if (!(slippage > 0 && slippage <= 0.5)) throw new Error('Invalid slippage')
  return { s, k, i: { from, to, amount: parseUnits(String(m.amount), from.decimals), evm: k.evm.address, sol: k.sol.address, slippage, apiKey: s.lifiKey } }
}

/** A swap or bridge was signed: the token it brings is read on that network from now on (security.ts holdingsFor). */
export async function rememberReceived(h: Pick<SwapHost, 'get' | 'set'>, r: Received | undefined) {
  if (!r) return
  const before = await h.get<KnownTokens>('knownTokens', {})
  const next = rememberToken(before, r.owner, r.token)
  if (next !== before) await h.set('knownTokens', next)
}

/** A plan as the confirm window shows it; a blocked one has no transaction and nothing to confirm. */
async function toPreview(plan: SwapPlan, h: SwapHost, s: Settings, k: Keys): Promise<Preview> {
  const id = crypto.randomUUID()
  const flags = plan.flags.map(({ level, message }) => ({ level, message }))
  const base: Preview = { id, kind: 'swap', title: plan.title, network: plan.network, chain: 'evm', chainId: plan.chainId, changes: plan.changes, flags, level: levelOf(flags), details: plan.details, needPassword: false, expiresAt: plan.expiresAt }
  if (!plan.tx || !plan.analysis) return { ...base, level: 'block' }
  const tx = plan.tx
  const an = plan.analysis
  const c = evmChain(tx.chainId)!
  const preview = h.markRpc(s, { ...base, fee: `up to ${trimUi(evmUi(an.feeWei, 18))} ${c.native}`, ...(await h.evmPassword(an)) })
  h.addPending(preview, () => run(id, tx, an, plan, h, k.account))
  return preview
}

/** A swap from Solana as the confirm window shows it: LI.FI's Solana transaction, simulated; a blocked one has nothing to confirm. */
async function toSolPreview(plan: SolSwapPlan, h: SwapHost, s: Settings, k: Keys): Promise<Preview> {
  const id = crypto.randomUUID()
  const flags = plan.flags.map(({ level, message }) => ({ level, message }))
  const base: Preview = { id, kind: 'swap', title: plan.title, network: plan.network, chain: 'solana', changes: [], flags, level: levelOf(flags), details: plan.details, programs: plan.programs, needPassword: false, expiresAt: plan.expiresAt }
  if (!plan.message || !plan.analysis || base.level === 'block') return { ...base, level: 'block' }
  const an = plan.analysis
  const message = plan.message
  const preview = h.markRpc(s, { ...base, changes: await h.solChanges(an), fee: formatUnits(an.fee, 9) + ' SOL', ...(await h.solPassword(an)) })
  h.addPending(preview, () => runSol(id, message, plan, h, s, k.account))
  return preview
}

/**
 * Signs and sends the Solana side, then journals it with the bridge: the entry stays «pending» after the Solana
 * transaction lands, until LI.FI reports the arrival on the EVM network (watchBridges). A Solana failure or an
 * expired blockhash ends it at once.
 */
async function runSol(id: string, message: Uint8Array, plan: SolSwapPlan, h: SwapHost, s: Settings, account: number) {
  const k = await h.needKeys()
  if (k.account !== account) throw new Error('Wallet changed: check the swap again')
  const rpc = await h.solRpc()
  await rememberReceived(h, plan.receive)
  const r = await sendSolSwap(rpc, message, (m) => solSign(m, k.sol.key), sendSolKnown)
  const e: JournalEntry = { id, t: Date.now(), account: k.account, kind: 'swap', chain: 'solana', assets: plan.journal.assets, network: NET_LABEL(s), title: plan.journal.title, status: 'sent', hash: r.signature, explorer: h.solExplorer(s, r.signature), bridge: plan.bridge }
  await h.journalAdd(e)
  void confirmSol(rpc, r.wire, r.signature, r.lastValidBlockHeight).then(
    (c) => (c.status === 'confirmed' ? kickBridges(h) : h.journalUpdate(id, { status: c.status, error: c.error })),
    () => undefined
  )
  return e
}

async function run(id: string, tx: EvmTx, an: EvmAnalysis, plan: SwapPlan, h: SwapHost, account: number) {
  const k = await h.needKeys()
  if (k.account !== account) throw new Error('Wallet changed: check the swap again')
  const c = evmChain(tx.chainId)!
  const bridge = plan.step === 'swap' ? plan.bridge : undefined
  const entry = (hash: string, error?: string): JournalEntry => ({ id, t: Date.now(), account: k.account, kind: 'swap', chain: 'evm', chainId: tx.chainId, assets: plan.journal.assets, network: c.name, title: plan.journal.title, status: 'sent', hash, explorer: c.explorer ? `${c.explorer}/tx/${hash}` : undefined, error, bridge })
  const watch = (hash: `0x${string}`) =>
    void waitEvm(tx.chainId, hash).then(
      // a bridge stays "pending" after its first transaction: LI.FI's status decides
      (st) => (st === 'failed' || !bridge ? h.journalUpdate(id, { status: st, error: undefined }) : kickBridges(h)),
      (e) => h.journalUpdate(id, { error: String(e?.message || e).slice(0, 120) })
    )
  // the token it brings is read from now on, even where no explorer finds it (BNB Chain)
  if (plan.step === 'swap') await rememberReceived(h, plan.receive)
  let hash: `0x${string}`
  try {
    hash = await signAndSendEvm(k.evm.key, tx, an)
  } catch (e) {
    // the answer was lost: the transaction may land, so it is recorded and watched (a retry would pay twice)
    if (e instanceof EvmSendUnknownError) {
      await h.journalAdd(entry(e.hash, 'Network response lost: check the explorer'))
      sent.set(id, { chainId: tx.chainId, hash: e.hash })
      watch(e.hash)
    }
    throw e
  }
  sent.set(id, { chainId: tx.chainId, hash })
  const e = entry(hash)
  await h.journalAdd(e)
  watch(hash)
  return e
}

export function kickBridges(h: SwapHost) {
  void h.settings().then((s) =>
    watchBridges({
      open: async () => (await h.get<JournalEntry[]>('journal', [])).filter((j) => j.bridge && j.status === 'sent'),
      patch: (id, p) => h.journalUpdate(id, p),
      apiKey: s.lifiKey
    })
  )
}

export async function evmSwapMessage(m: any, h: SwapHost): Promise<unknown> {
  switch (m.type) {
    case 'evmswap:quote':
      return quoteView((await input(m, h)).i)
    case 'evmswap:prepare': {
      const { s, k, i } = await input(m, h)
      if (i.from.chain === 'solana') return { step: 'swap', preview: await toSolPreview(await planSolSwap(i, await h.solRpc()), h, s, k) }
      const plan = await planSwap(i)
      return { step: plan.step, preview: await toPreview(plan, h, s, k) }
    }
    case 'evmswap:retire':
      // the form shows a fresh quote instead of an expired one, but never while the old one is being signed
      return h.dropPending(String(m.id))
    case 'evmswap:wait': {
      // the approval of the previous step: the next quote is built only once it is in a block
      const tx = sent.get(String(m.id))
      if (!tx) throw new Error('Approval transaction not found: start the swap again')
      return waitEvm(tx.chainId, tx.hash)
    }
    case 'evmswap:slippage':
      if (m.value !== undefined) {
        const v = Number(m.value)
        if (!(v > 0 && v <= 0.5)) throw new Error('Invalid slippage')
        await h.set(SLIPPAGE_KEY, v)
      }
      return h.get<number>(SLIPPAGE_KEY, DEFAULT_SLIPPAGE)
    case 'evmswap:token': {
      const s = await h.settings()
      return lifiToken(Number(m.chainId), String(m.query || ''), { apiKey: s.lifiKey })
    }
    case 'evmswap:search': {
      // «You get»: ticker, name or contract address on an EVM network (tokens without a route come with the reason)
      const s = await h.settings()
      return searchSwapTokens(Number(m.chainId), String(m.query || '').slice(0, 64), { apiKey: s.lifiKey })
    }
    case 'evmswap:watch':
      kickBridges(h)
      return true
  }
  throw new Error('unknown command ' + m.type)
}
