// Native SOL staking on Android, without the screens (staking.tsx): stake accounts, validators (node + Stakewiz,
// cached), and each operation as a preview that Confirm runs with the fingerprint and records in the history.
import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  STAKE_SPACE,
  b58,
  confirmSol,
  formatUnits,
  listStakeAccounts,
  loadValidators,
  pickValidator,
  planStakeOp,
  sendSolKnown,
  signRefusal,
  solSign,
  stakewizInfo,
  wireTx,
  type StakeAccount,
  type StakeOp,
  type Validator,
  type ValidatorInfo
} from '@qwallet/core'
import { activeRow, addPending, customRpc, journal, journalSet, levelOf, netLabel, solChanges, solExplorer, solRpc, withKeys, type JournalEntry, type Preview, type Store } from './wallet'

export interface Overview {
  accounts: StakeAccount[]
  partial: boolean
  epoch: bigint
  rent: bigint
  minimum: bigint
  balance?: bigint
}
/** requests for the same wallet running now: the DeFi row and the staking screen opened from it share one */
const overviewRuns = new Map<string, Promise<Overview>>()
export function stakeOverview(s: Store): Promise<Overview> {
  if (!s.sol) return Promise.reject(new Error('This wallet has no Solana address'))
  const key = `${s.sol}|${s.settings.mainnet}|${s.settings.solMainRpc || ''}`
  const cur = overviewRuns.get(key)
  if (cur) return cur
  const run: Promise<Overview> = readOverview(s.sol, solRpc(s.settings)).finally(() => void (overviewRuns.get(key) === run && overviewRuns.delete(key)))
  overviewRuns.set(key, run)
  return run
}
async function readOverview(owner: string, rpc: ReturnType<typeof solRpc>): Promise<Overview> {
  const [r, rent, min, bal] = await Promise.all([
    listStakeAccounts(rpc, owner),
    rpc<number>('getMinimumBalanceForRentExemption', [STAKE_SPACE]).catch(() => 2_282_880),
    rpc<any>('getStakeMinimumDelegation', []).catch(() => null),
    rpc<any>('getBalance', [owner, { commitment: 'confirmed' }]).catch(() => null)
  ])
  return { ...r, rent: BigInt(rent), minimum: BigInt(min?.value ?? 1), balance: bal?.value !== undefined ? BigInt(bal.value) : undefined }
}

const WIZ_KEY = 'qwallet.stakewiz'
const WIZ_TTL = 6 * 3600_000
let wizMem: Map<string, ValidatorInfo> | null = null
let wizAt = 0
let listMem: { net: string; at: number; list: Validator[] } | null = null
async function wiz(wait: boolean): Promise<{ info: Map<string, ValidatorInfo> | null; pending: boolean }> {
  if (!wizMem) {
    const raw = await AsyncStorage.getItem(WIZ_KEY).catch(() => null)
    const c = raw ? (JSON.parse(raw) as { at: number; rows: [string, ValidatorInfo][] }) : null
    if (c) {
      wizMem = new Map(c.rows)
      wizAt = c.at
    }
  }
  if (wizMem && Date.now() - wizAt < WIZ_TTL) return { info: wizMem, pending: false }
  const load = stakewizInfo().then(
    async (m) => {
      wizMem = m
      wizAt = Date.now()
      await AsyncStorage.setItem(WIZ_KEY, JSON.stringify({ at: Date.now(), rows: [...m] })).catch(() => undefined)
      return m
    },
    () => null
  )
  if (wait) return { info: (await load) ?? wizMem, pending: false }
  return { info: wizMem, pending: true }
}
/** the node's list is asked again after this long */
const LIST_TTL = 600_000
/**
 * The node's validators, with Stakewiz names and yields on mainnet (`wait` waits for them on a cold start). Always
 * from the node (kept in memory for LIST_TTL): the stored copy the screens show first never gets here.
 */
export async function stakeValidators(s: Store, wait = false): Promise<{ list: Validator[]; pick?: string; pending: boolean }> {
  const w = s.settings.mainnet ? await wiz(wait) : { info: null, pending: false }
  const net = s.settings.mainnet ? 'main' : 'test'
  if (!listMem || listMem.net !== net || Date.now() - listMem.at > LIST_TTL || (wait && w.info)) listMem = { net, at: Date.now(), list: await loadValidators(solRpc(s.settings), w.info ?? undefined, { estimate: s.settings.mainnet }) }
  return { list: listMem.list, pick: pickValidator(listMem.list)?.vote, pending: w.pending }
}
/** What the preview checks a validator by (delinquent, commission, superminority): the node's list, never older than LIST_TTL. */
async function liveValidator(s: Store, vote: string): Promise<Validator> {
  const net = s.settings.mainnet ? 'main' : 'test'
  if (!listMem || listMem.net !== net || Date.now() - listMem.at > LIST_TTL) await stakeValidators(s)
  const v = listMem?.list.find((x) => x.vote === vote)
  // the list holds the validators that vote: one missing from it may have stopped
  if (!v) throw new Error('This validator is not voting right now or has left the network list: pick another one')
  return v
}

/** A staking operation as a preview; Confirm runs it with the fingerprint. */
export async function prepareStake(s: Store, op: StakeOp, validatorName?: string): Promise<Preview> {
  const refusal = signRefusal(activeRow(s), 'solana')
  if (refusal) throw new Error(refusal)
  const st = s.settings
  const owner = s.sol!
  const rpc = solRpc(st)
  const validator = op.kind === 'stake' ? await liveValidator(s, op.vote) : undefined
  const plan = await planStakeOp(rpc, owner, op, { priority: st.mainnet, validator, validatorName })
  const flags: Preview['flags'] = [...plan.analysis.flags, ...plan.notes]
  const host = customRpc(st, 'solana')
  if (host) flags.push({ level: 'info', message: `This preview is built from the reply of node ${host}, which was set by hand in settings. If you did not add it, cancel` })
  const id = Math.random().toString(36).slice(2) + Date.now().toString(36)
  const preview: Preview = { id, kind: 'stake', title: plan.title, network: netLabel(st), changes: await solChanges(st, plan.analysis), fee: formatUnits(plan.analysis.fee, 9) + ' SOL', details: plan.details, flags, level: levelOf(flags), rpc: host, expiresAt: Date.now() + 60_000 }
  addPending(preview, () =>
    withKeys(plan.title, async (k) => {
      if (k.sol.address !== owner) throw new Error('The wallet changed: check the action again')
      const sig = solSign(plan.built.message, k.sol.key)
      const tx = wireTx([sig], plan.built.message)
      const signature = b58.encode(sig)
      // a lost answer is not a failure: confirmSol re-sends the same bytes until they land or expire
      await sendSolKnown(rpc, tx, signature)
      overviewRuns.clear() // a view read before the operation is not handed out after it
      const e: JournalEntry = { id, t: Date.now(), account: k.account, kind: 'stake', chain: 'solana', assets: [{ symbol: 'SOL', chain: 'solana' }], network: netLabel(st), title: plan.journalTitle, status: 'sent', hash: signature, explorer: solExplorer(st, signature) }
      await journal(e)
      void confirmSol(rpc, tx, signature, plan.built.lastValidBlockHeight).then((r) => journalSet(id, { status: r.status, error: r.error }))
      return e
    })
  )
  return preview
}
