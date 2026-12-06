// Background side of staking in Ethereum (Lido), BNB Chain, Tron and TON: the network screen, validators, and each
// operation as an ordinary preview (simulated or checked by the node, confirmed in the popup with the usual password
// rules, signed here, recorded in the history). The core builds everything (stake/hub.ts); this file only adds the
// keys, the limits and the journal, the same ones every other operation uses.
import { EvmSendUnknownError, evmChain, extraAddress, type EvmAnalysis, type Keys } from '@qwallet/core'
import { dropCached, STAKE_NET_INFO, type NetStake, type NetStakePlan, type StakeCtx, type StakeRequest, type StakeView } from '@qwallet/core/stake/view'
import { planNetStake, sendNetStake, stakeValidators, stakeView, waitStakeSent, type StakeSent } from '@qwallet/core/stake/hub'
import type { JournalEntry, Level, Preview, Settings } from './shared'
import { guardSign } from './accounts-bg'

export interface NetStakeDeps {
  needKeys: () => Promise<Keys>
  settings: () => Promise<Settings>
  markRpc: (s: Settings, p: Preview) => Preview
  addPending: (preview: Preview, run: () => Promise<unknown>) => void
  journalAdd: (e: JournalEntry) => Promise<void>
  journalUpdate: (id: string, patch: Partial<JournalEntry>) => Promise<void>
  evmPassword: (a: EvmAnalysis) => Promise<Pick<Preview, 'needPassword' | 'passwordReason'>>
  overLimit: (key: string, raw: bigint) => Promise<boolean>
  /** follows Tron and TON entries until they settle */
  watchExtra: () => void
}

const LIMIT_REASON = 'Amount is over your limit: enter your password'
const levelOf = (flags: { level: Level }[]): Level => (flags.some((f) => f.level === 'block') ? 'block' : flags.some((f) => f.level === 'warn') ? 'warn' : 'ok')
/** Sent steps by preview id: a two-step operation waits for its first transaction before the second preview. */
const sent = new Map<string, StakeSent>()

const storageCache = {
  get: async (k: string) => ((await chrome.storage.local.get(k))[k] as string | undefined) ?? null,
  set: async (k: string, v: string) => chrome.storage.local.set({ [k]: v })
}
function ctxOf(k: Keys, s: Settings): StakeCtx {
  const testnet = !s.mainnet
  const tonPub = k.extra.ton.pub?.some((b) => b !== 0) ? k.extra.ton.pub : undefined
  return { mainnet: s.mainnet, evm: k.evm.address || undefined, tron: extraAddress(k.extra, 'tron', testnet) || undefined, ton: extraAddress(k.extra, 'ton', testnet) || undefined, tonPub, cache: storageCache }
}

async function prepare(d: NetStakeDeps, req: StakeRequest): Promise<{ preview: Preview; next?: StakeRequest }> {
  const net = req.net
  const family = STAKE_NET_INFO[net].family
  await guardSign(family)
  const k = await d.needKeys()
  const s = await d.settings()
  const ctx = ctxOf(k, s)
  const plan = await planNetStake(req, ctx)
  const id = crypto.randomUUID()
  const flags = plan.flags.map(({ level, message }) => ({ level, message }))
  const base: Preview = { id, kind: 'stake', title: plan.title, network: plan.network, chain: plan.family, chainId: plan.chainId, changes: plan.changes, fee: plan.fee, details: plan.details, flags, level: levelOf(flags), needPassword: false, expiresAt: plan.expiresAt }
  if (!plan.sign) return { preview: { ...base, level: 'block' } }
  let pw: Pick<Preview, 'needPassword' | 'passwordReason'> = { needPassword: false }
  if (plan.sign.family === 'evm') pw = await d.evmPassword(plan.sign.analysis)
  else if (plan.spend && (await d.overLimit(plan.spend.key, plan.spend.amount))) pw = { needPassword: true, passwordReason: LIMIT_REASON }
  const preview = d.markRpc(s, { ...base, ...pw })
  d.addPending(preview, () => run(d, id, plan, k.account, s))
  return { preview, next: plan.next }
}

async function run(d: NetStakeDeps, id: string, plan: NetStakePlan, account: number, s: Settings) {
  const k = await d.needKeys()
  // the wallet was switched after the preview: its key would not match the transaction
  if (k.account !== account) throw new Error('Wallet changed: check the transaction again')
  const chain = plan.family
  const entry = (hash: string, explorer?: string, extra: Record<string, unknown> = {}, error?: string): JournalEntry => ({ id, t: Date.now(), account: k.account, kind: 'stake', chain, chainId: plan.chainId, assets: [{ symbol: plan.symbol, chain, chainId: plan.chainId }], network: plan.network, title: plan.journalTitle, status: 'sent', hash, explorer, error, ...(extra as any) })
  const evmExplorer = (hash: string) => (plan.chainId && evmChain(plan.chainId)?.explorer ? `${evmChain(plan.chainId)!.explorer}/tx/${hash}` : undefined)
  let r: Awaited<ReturnType<typeof sendNetStake>>
  try {
    r = await sendNetStake(plan, { evm: k.evm.key, tron: k.extra.tron.key, ton: k.extra.ton.key })
  } catch (e) {
    // the answer was lost: the transaction may land, so it is recorded and watched (a retry would pay twice)
    if (e instanceof EvmSendUnknownError) {
      await d.journalAdd(entry(e.hash, evmExplorer(e.hash), {}, 'Network response lost: check the explorer'))
      sent.set(id, { family: 'evm', chainId: plan.chainId, hash: e.hash, testnet: !s.mainnet })
      void waitStakeSent(sent.get(id)!).then((st) => d.journalUpdate(id, { status: st, error: undefined }), () => undefined)
    }
    throw e
  }
  const e = entry(r.hash, r.explorer, r.check ? { check: { ...r.check, testnet: !s.mainnet } } : {})
  await d.journalAdd(e)
  sent.set(id, r.sent)
  dropCached(plan.req.net)
  if (plan.family === 'evm') void waitStakeSent(r.sent).then((st) => (dropCached(plan.req.net), d.journalUpdate(id, { status: st })), (err) => d.journalUpdate(id, { error: String(err?.message || err).slice(0, 120) }))
  else d.watchExtra()
  return e
}

/** Messages "stakenet:*" from the popup; undefined for anything else. */
export function netStakeRouter(d: NetStakeDeps) {
  const view = async (net: NetStake): Promise<StakeView> => {
    const k = await d.needKeys()
    return stakeView(net, ctxOf(k, await d.settings()))
  }
  return async (m: { type: string; [k: string]: any }): Promise<unknown> => {
    const net = String(m.net || m.req?.net) as NetStake
    if (!['eth', 'bnb', 'trx', 'ton'].includes(net)) throw new Error('Unknown staking network')
    switch (m.type) {
      case 'stakenet:view':
        return view(net)
      case 'stakenet:summary': {
        const v = await view(net)
        return { staked: v.staked, sub: v.sub, mainnetOnly: v.mainnetOnly }
      }
      case 'stakenet:validators': {
        const k = await d.needKeys()
        return stakeValidators(net, ctxOf(k, await d.settings()))
      }
      case 'stakenet:prepare': {
        const req = m.req as StakeRequest
        const args = Object.fromEntries(Object.entries(req?.args || {}).map(([a, b]) => [String(a), String(b)]))
        return prepare(d, { net, op: String(req?.op || ''), args })
      }
      case 'stakenet:wait': {
        const x = sent.get(String(m.id))
        if (!x) throw new Error('First step not found: start again')
        return waitStakeSent(x)
      }
    }
    return undefined
  }
}
