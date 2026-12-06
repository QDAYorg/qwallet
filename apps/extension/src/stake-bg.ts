// Background side of native SOL staking: the active wallet's stake accounts, the validator list (node + Stakewiz,
// cached), and the three operations as ordinary previews: simulated, confirmed in the popup, signed here, recorded
// in the history.
import {
  STAKE_SPACE,
  b58,
  confirmSol,
  formatUnits,
  listStakeAccounts,
  loadValidators,
  pickValidator,
  planStakeOp,
  parseUnits,
  sendSolKnown,
  solSign,
  stakewizInfo,
  wireTx,
  type Keys,
  type Rpc,
  type SolAnalysis,
  type StakeOp,
  type Validator,
  type ValidatorInfo
} from '@qwallet/core'
import { NET_LABEL, type Change, type JournalEntry, type Level, type Preview, type Settings } from './shared'
import { guardSign } from './accounts-bg'

export interface StakeDeps {
  needKeys: () => Promise<Keys>
  settings: () => Promise<Settings>
  solRpc: () => Promise<Rpc>
  solChanges: (a: SolAnalysis) => Promise<Change[]>
  markRpc: (s: Settings, p: Preview) => Preview
  pending: Map<string, { preview: Preview; run: () => Promise<unknown> }>
  journalAdd: (e: JournalEntry) => Promise<void>
  journalUpdate: (id: string, patch: Partial<JournalEntry>) => Promise<void>
  solExplorer: (s: Settings, sig: string) => string
}

/** A stake account as the popup gets it (amounts in SOL as text: messages cannot carry bigint). */
export interface StakeRow {
  address: string
  sol: string
  stakeSol: string
  state: 'activating' | 'active' | 'deactivating' | 'inactive'
  voter?: string
  /** the stake authority is someone else: unstaking is not possible from here */
  foreignStaker: boolean
  locked: boolean
}
export interface ValidatorRow {
  vote: string
  name?: string
  image?: string
  website?: string
  commission: number
  apy?: number
  score?: number
  /** activated stake, whole SOL */
  stakeSol: number
  superminority: boolean
}

const levelOf = (flags: { level: Level }[]): Level => (flags.some((f) => f.level === 'block') ? 'block' : flags.some((f) => f.level === 'warn') ? 'warn' : 'ok')
const netKey = (s: Settings) => (s.mainnet ? 'main' : s.localnet ? 'local' : 'test')

/* ---------------- validators (cached: the list is large and changes slowly) ---------------- */
const WIZ_TTL = 6 * 3600_000
const LIST_TTL = 10 * 60_000
let listCache: { net: string; at: number; list: Validator[] } | null = null
let wizMem: Map<string, ValidatorInfo> | null = null
let wizLoad: Promise<Map<string, ValidatorInfo> | null> | null = null

async function wizCached(): Promise<{ info: Map<string, ValidatorInfo> | null; stale: boolean }> {
  if (wizMem) return { info: wizMem, stale: false }
  const { stakewiz } = await chrome.storage.local.get('stakewiz')
  const c = stakewiz as { at: number; rows: [string, ValidatorInfo][] } | undefined
  if (c?.rows) wizMem = new Map(c.rows)
  return { info: wizMem, stale: !c || Date.now() - c.at > WIZ_TTL }
}
function wizRefresh(): Promise<Map<string, ValidatorInfo> | null> {
  wizLoad ??= stakewizInfo().then(
    async (m) => {
      wizMem = m
      await chrome.storage.local.set({ stakewiz: { at: Date.now(), rows: [...m] } })
      return m
    },
    () => null
  ).finally(() => (wizLoad = null))
  return wizLoad
}

async function validators(d: StakeDeps, wait: boolean): Promise<{ list: ValidatorRow[]; pick?: string; infoPending: boolean }> {
  const s = await d.settings()
  let info: Map<string, ValidatorInfo> | null = null
  let infoPending = false
  if (s.mainnet) {
    const c = await wizCached()
    info = c.info
    if (c.stale || !info) {
      if (wait) info = (await wizRefresh()) ?? info
      else {
        void wizRefresh()
        infoPending = true
      }
    }
  }
  const net = netKey(s)
  if (!listCache || listCache.net !== net || Date.now() - listCache.at > LIST_TTL || (wait && info)) {
    listCache = { net, at: Date.now(), list: await loadValidators(await d.solRpc(), info ?? undefined, { estimate: s.mainnet }) }
  }
  const list = listCache.list
  return {
    list: list.map((v) => ({ vote: v.vote, name: v.name, image: v.image, website: v.website, commission: v.commission, apy: v.apy, score: v.score, stakeSol: Number(v.activatedStake / 1_000_000_000n), superminority: v.superminority })),
    pick: pickValidator(list)?.vote,
    infoPending
  }
}

/* ---------------- operations ---------------- */
async function prepare(d: StakeDeps, op: StakeOp, validatorName?: string): Promise<Preview> {
  await guardSign('solana')
  const k = await d.needKeys()
  const s = await d.settings()
  const owner = k.sol.address
  const rpc = await d.solRpc()
  const validator = op.kind === 'stake' ? listCache?.list.find((v) => v.vote === op.vote) : undefined
  const plan = await planStakeOp(rpc, owner, op, { priority: s.mainnet, validator, validatorName })
  const flags: Preview['flags'] = [...plan.analysis.flags, ...plan.notes]
  const id = crypto.randomUUID()
  const changes = await d.solChanges(plan.analysis)
  const preview: Preview = d.markRpc(s, { id, kind: 'stake', title: plan.title, network: NET_LABEL(s), chain: 'solana', changes, fee: formatUnits(plan.analysis.fee, 9) + ' SOL', details: plan.details, flags, level: levelOf(flags), needPassword: false, expiresAt: Date.now() + 60_000 })
  d.pending.set(id, {
    preview,
    run: async () => {
      const kk = await d.needKeys()
      // the wallet was switched after the preview: its key would not match the transaction
      if (kk.sol.address !== owner) throw new Error('Wallet changed: check the transaction again')
      const sig = solSign(plan.built.message, kk.sol.key)
      const tx = wireTx([sig], plan.built.message)
      const signature = b58.encode(sig)
      // a lost answer is not a failure: confirmSol re-sends the same bytes until they land or expire
      await sendSolKnown(rpc, tx, signature)
      const sol = changes.find((c) => c.symbol === 'SOL')
      const entry: JournalEntry = { id, t: Date.now(), account: kk.account, kind: 'stake', chain: 'solana', assets: [{ symbol: 'SOL', icon: sol?.icon, chain: 'solana' }], network: NET_LABEL(s), title: plan.journalTitle, status: 'sent', hash: signature, explorer: d.solExplorer(s, signature) }
      await d.journalAdd(entry)
      void confirmSol(rpc, tx, signature, plan.built.lastValidBlockHeight).then((r) => d.journalUpdate(id, { status: r.status, error: r.error }))
      return entry
    }
  })
  return preview
}

/** Messages "stake:*" from the popup; undefined for anything else. */
export function stakeRouter(d: StakeDeps) {
  return async (m: { type: string; [k: string]: any }): Promise<unknown> => {
    switch (m.type) {
      case 'stake:list': {
        const k = await d.needKeys()
        if (!k.sol.address) throw new Error('This wallet has no Solana address')
        const rpc = await d.solRpc()
        const [r, rent, min, bal] = await Promise.all([
          listStakeAccounts(rpc, k.sol.address),
          rpc<number>('getMinimumBalanceForRentExemption', [STAKE_SPACE]).catch(() => 2_282_880),
          rpc<any>('getStakeMinimumDelegation', []).catch(() => null),
          rpc<any>('getBalance', [k.sol.address, { commitment: 'confirmed' }]).catch(() => null)
        ])
        const rows: StakeRow[] = r.accounts.map((a) => ({ address: a.address, sol: formatUnits(a.lamports, 9), stakeSol: formatUnits(a.stake, 9), state: a.state, voter: a.voter, foreignStaker: a.staker !== k.sol.address, locked: !!a.lockedUntil }))
        return { accounts: rows, partial: r.partial, epoch: Number(r.epoch), rentSol: formatUnits(BigInt(rent), 9), minimumSol: formatUnits(BigInt(min?.value ?? 1), 9), balanceSol: bal?.value !== undefined ? formatUnits(BigInt(bal.value), 9) : undefined }
      }
      case 'stake:validators':
        return validators(d, !!m.wait)
      case 'stake:prepare':
        return prepare(d, { kind: 'stake', vote: String(m.vote), amount: parseUnits(String(m.amount), 9) }, m.name ? String(m.name) : undefined)
      case 'stake:prepareDeactivate':
        return prepare(d, { kind: 'deactivate', stake: String(m.stake) }, m.name ? String(m.name) : undefined)
      case 'stake:prepareWithdraw':
        return prepare(d, { kind: 'withdraw', stake: String(m.stake) })
    }
    return undefined
  }
}
