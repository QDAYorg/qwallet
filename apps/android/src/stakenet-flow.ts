// Staking in Ethereum (Lido), BNB Chain, Tron and TON on Android, without the screens (stakenet.tsx): the network
// screen, validators, and each operation as a preview in the shared pending list, which Confirm runs with the
// fingerprint and records in the history. The core builds and checks everything (stake/hub.ts).
import AsyncStorage from '@react-native-async-storage/async-storage'
import { EvmSendUnknownError, evmChain, signRefusal } from '@qwallet/core'
import { planNetStake, sendNetStake, stakeValidators, stakeView, waitStakeSent, type StakeSent } from '@qwallet/core/stake/hub'
import { dropCached, STAKE_NET_INFO, type NetStake, type NetStakePlan, type StakeCache, type StakeCtx, type StakeRequest, type StakeView, type StakeWallet, type ValidatorView } from '@qwallet/core/stake/view'
import { cacheOwner, type CacheOwner } from '@qwallet/core/viewcache'
import { activeRow, addPending, addressFor, customRpc, journal, journalSet, levelOf, watchExtra, withKeys, type JournalEntry, type Preview, type Store } from './wallet'

const cache: StakeCache = { get: (k) => AsyncStorage.getItem('qwallet.' + k), set: (k, v) => AsyncStorage.setItem('qwallet.' + k, v) }
const rid = () => Math.random().toString(36).slice(2) + Date.now().toString(36)
const fromHexKey = (h?: string) => (h && /^[0-9a-f]{64}$/i.test(h) ? Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16))) : undefined)
/** Sent steps by preview id: a two-step operation waits for its first transaction before the second preview. */
const sent = new Map<string, StakeSent>()

export function stakeWallet(s: Store): StakeWallet {
  const r = activeRow(s)
  return { kind: r?.kind, network: r?.network, sol: s.sol, evm: s.evm, tron: addressFor(s, 'tron'), ton: addressFor(s, 'ton') }
}
const ctxOf = (s: Store): StakeCtx => ({ mainnet: s.settings.mainnet, evm: (s.evm || undefined) as `0x${string}` | undefined, tron: addressFor(s, 'tron') || undefined, ton: addressFor(s, 'ton') || undefined, tonPub: fromHexKey(s.tonPub), cache })

/** Whose screen of a network it is: the wallet's address there, and the network mode. null without one. */
export function stakeOwner(s: Store, net: NetStake): CacheOwner | null {
  const f = STAKE_NET_INFO[net].family
  const a = f === 'evm' ? s.evm : f === 'tron' || f === 'ton' ? addressFor(s, f) : s.sol
  return a ? cacheOwner([a], s.settings.mainnet) : null
}
/** views being read now: the DeFi line and the screen opened from it share one request */
const viewRuns = new Map<string, Promise<StakeView>>()
export function stakeNetView(s: Store, net: NetStake): Promise<StakeView> {
  const o = stakeOwner(s, net)
  const key = `${net}|${o?.id}|${s.settings.mainnet}`
  const cur = viewRuns.get(key)
  if (cur) return cur
  const run: Promise<StakeView> = stakeView(net, ctxOf(s)).finally(() => void (viewRuns.get(key) === run && viewRuns.delete(key)))
  viewRuns.set(key, run)
  return run
}
/** After an operation: the network's kept values and any view read before it are not used again. */
function forget(net: NetStake) {
  dropCached(net)
  for (const k of [...viewRuns.keys()]) if (k.startsWith(net + '|')) viewRuns.delete(k)
}
/** The line on the DeFi tab: what is staked, from a view. */
export const stakeSummaryOf = (v: StakeView) => ({ staked: v.staked, sub: v.sub, mainnetOnly: v.mainnetOnly })
export const stakeNetValidators = (s: Store, net: NetStake): Promise<ValidatorView[]> => stakeValidators(net, ctxOf(s))

/** One operation as a preview; Confirm runs it with the fingerprint. `next` is the step after it, if any. */
export async function prepareNetStake(s: Store, req: StakeRequest): Promise<{ preview: Preview; next?: StakeRequest }> {
  const family = STAKE_NET_INFO[req.net].family
  const refusal = signRefusal(activeRow(s), family) // a watched wallet, or a key of another network
  if (refusal) throw new Error(refusal)
  const plan = await planNetStake(req, ctxOf(s))
  const flags = plan.flags.map(({ level, message }) => ({ level, message }))
  const host = family === 'evm' ? customRpc(s.settings, 'evm', plan.chainId) : undefined
  if (host) flags.push({ level: 'info', message: `This preview is built from the reply of node ${host}, which was set by hand in settings. If you did not add it, cancel` })
  const preview: Preview = { id: rid(), kind: 'stake', title: plan.title, network: plan.network, changes: plan.changes, fee: plan.fee, details: plan.details, flags, level: levelOf(flags), rpc: host, expiresAt: plan.expiresAt }
  if (!plan.sign) return { preview: { ...preview, level: 'block' } }
  addPending(preview, () => withKeys(plan.title, (k) => run(preview.id, plan, k.account, { evm: k.evm.key, tron: k.extra.tron.key, ton: k.extra.ton.key })))
  return { preview, next: plan.next }
}

async function run(id: string, plan: NetStakePlan, account: number, keys: { evm?: Uint8Array; tron?: Uint8Array; ton?: Uint8Array }): Promise<JournalEntry> {
  const chain = plan.family
  const evmExplorer = (hash: string) => (plan.chainId && evmChain(plan.chainId)?.explorer ? `${evmChain(plan.chainId)!.explorer}/tx/${hash}` : undefined)
  const entry = (hash: string, explorer?: string, error?: string): JournalEntry => ({ id, t: Date.now(), account, kind: 'stake', chain, assets: [{ symbol: plan.symbol, chain, chainId: plan.chainId }], network: plan.network, title: plan.journalTitle, status: 'sent', hash, explorer, error })
  let r: Awaited<ReturnType<typeof sendNetStake>>
  try {
    r = await sendNetStake(plan, keys)
  } catch (e) {
    // the answer was lost: the transaction may land, so it is recorded and watched (a retry would pay twice)
    if (e instanceof EvmSendUnknownError) {
      await journal(entry(e.hash, evmExplorer(e.hash), 'The network reply was lost: check the explorer'))
      const x: StakeSent = { family: 'evm', chainId: plan.chainId, hash: e.hash, testnet: plan.testnet }
      sent.set(id, x)
      void waitStakeSent(x).then((st) => journalSet(id, { status: st, error: undefined }), () => undefined)
    }
    throw e
  }
  const e: JournalEntry = { ...entry(r.hash, r.explorer ?? evmExplorer(r.hash)), ...(r.check ? { check: { ...r.check, testnet: plan.testnet } } : {}) }
  await journal(e)
  sent.set(id, r.sent)
  forget(plan.req.net)
  if (plan.family === 'evm') void waitStakeSent(r.sent).then((st) => (forget(plan.req.net), journalSet(id, { status: st })), () => undefined)
  else watchExtra()
  return e
}

/** The first step of a two-step operation: 'none' when it was never sent (the preview was closed). */
export async function waitNetStake(id: string): Promise<'confirmed' | 'failed' | 'none'> {
  const x = sent.get(id)
  if (!x) return 'none'
  return waitStakeSent(x)
}
