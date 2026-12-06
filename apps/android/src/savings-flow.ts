// «Savings» on Android without the screens (savings.tsx): the view of the active wallet, and each step of a deposit
// or a withdrawal as a preview in the shared pending list, which Confirm runs with the fingerprint and records in the
// history. The core builds and checks everything (core/savings). Nothing here runs on its own: only a button does.
import { defi, defiOwner } from './defi-data'
import { EvmSendUnknownError, evmChain, signRefusal, waitEvm } from '@qwallet/core'
import { planSavings, savingsMax, savingsView, sendSavings, type SavingsPlan, type SavingsRequest, type SavingsView } from '@qwallet/core/savings'
import { cacheOwner, type CacheOwner } from '@qwallet/core/viewcache'
import { activeRow, addPending, customRpc, journal, journalSet, levelOf, solChanges, solRpc, withKeys, type JournalEntry, type Preview, type Store } from './wallet'

const rid = () => Math.random().toString(36).slice(2) + Date.now().toString(36)
/** steps sent, by preview id: a step with a `next` waits for its transaction before the next preview */
const sent = new Map<string, Promise<'confirmed' | 'failed' | 'expired'>>()

/** Whose savings: the active wallet's Solana and EVM addresses, mainnet only. null without them. */
export function savingsOwner(s: Store): CacheOwner | null {
  if (!s.settings.mainnet || (!s.sol && !s.evm)) return null
  return cacheOwner([s.sol, s.evm], true)
}
const ctxOf = (s: Store) => ({ sol: s.sol || undefined, evm: (s.evm || undefined) as `0x${string}` | undefined, rpc: solRpc(s.settings) })

/** the view being read now: the DeFi line and the screen share one request */
let viewRun: { key: string; p: Promise<SavingsView> } | null = null
export function loadSavings(s: Store): Promise<SavingsView> {
  const key = `${savingsOwner(s)?.id}`
  if (viewRun?.key === key) return viewRun.p
  const p = savingsView(ctxOf(s)).finally(() => void (viewRun?.p === p && (viewRun = null)))
  viewRun = { key, p }
  return p
}

/** Whether the active wallet may sign in this family (not a watched address, not a key of the other network). */
export const savingsRefusal = (s: Store, family: 'solana' | 'evm') => signRefusal(activeRow(s), family)

/** «Max» of a coin: native coins keep the fees back. UI units in, base units out. */
export const savingsMaxOf = (coinKey: string, balance: bigint) => savingsMax(coinKey, balance)

/** One step as a preview; Confirm runs it with the fingerprint. `next` is the step after it, if any. */
export async function prepareSavings(s: Store, req: SavingsRequest): Promise<{ preview: Preview; next?: SavingsRequest }> {
  if (!s.settings.mainnet) throw new Error('Savings only work on mainnet')
  const plan = await planSavings(req, ctxOf(s))
  const refusal = savingsRefusal(s, plan.family)
  if (refusal) throw new Error(refusal)
  const flags = plan.flags.map(({ level, message }) => ({ level, message }))
  const host = plan.family === 'evm' ? customRpc(s.settings, 'evm', plan.chainId) : customRpc(s.settings, 'solana')
  if (host) flags.push({ level: 'info', message: `This preview is built from the reply of node ${host}, which was set by hand in settings. If you did not add it, cancel` })
  const changes = plan.solAnalysis ? await solChanges(s.settings, plan.solAnalysis) : plan.changes
  const title = plan.step ? `${plan.title} · step ${plan.step.n} of ${plan.step.of}` : plan.title
  const preview: Preview = { id: rid(), kind: 'stake', title, network: plan.network, changes, fee: plan.fee, details: plan.details, flags, level: levelOf(flags), rpc: host, expiresAt: plan.expiresAt }
  if (!plan.sign) return { preview: { ...preview, level: 'block' } }
  addPending(preview, () => withKeys(plan.title, (k) => run(s, preview.id, plan, k.account, { evm: k.evm.key, sol: { key: k.sol.key, address: k.sol.address } })))
  return { preview, next: plan.next }
}

async function run(s: Store, id: string, plan: SavingsPlan, account: number, keys: Parameters<typeof sendSavings>[1]): Promise<JournalEntry> {
  const chain = plan.family
  const c = plan.chainId ? evmChain(plan.chainId) : undefined
  const explorer = (hash: string) => (chain === 'solana' ? `https://solscan.io/tx/${hash}` : c?.explorer ? `${c.explorer}/tx/${hash}` : undefined)
  const entry = (hash: string, error?: string): JournalEntry => ({ id, t: Date.now(), account, kind: 'stake', chain, assets: [{ symbol: plan.symbol, chain, chainId: plan.chainId }], network: plan.network, title: plan.journalTitle, status: 'sent', hash, explorer: explorer(hash), error })
  let r: Awaited<ReturnType<typeof sendSavings>>
  try {
    r = await sendSavings(plan, keys, solRpc(s.settings))
  } catch (e) {
    // the answer was lost: the transaction may land, so it is recorded and watched (a retry would pay twice)
    if (e instanceof EvmSendUnknownError && plan.chainId) {
      await journal(entry(e.hash, 'The network reply was lost: check the explorer'))
      const waited = waitEvm(plan.chainId!, e.hash)
      sent.set(id, waited)
      void waited.then((st) => journalSet(id, { status: st, error: undefined }), () => undefined)
    }
    throw e
  }
  const e = entry(r.hash, r.error)
  await journal(e)
  const waited = r.wait()
  sent.set(id, waited)
  viewRun = null
  void waited.then(
    (st) => {
      viewRun = null
      void journalSet(id, { status: st })
      // the receipt (jlUSDC, an aToken, JitoSOL) is a DeFi position now: Home counts it once the positions are read
      const o = defiOwner(s)
      if (o) void defi.refresh(o, { earned: false })
    },
    () => undefined
  )
  return e
}

/** The step before the next one: 'none' when it was never sent (the preview was closed). */
export async function waitSavings(id: string): Promise<'confirmed' | 'failed' | 'expired' | 'none'> {
  return sent.get(id) ?? 'none'
}
