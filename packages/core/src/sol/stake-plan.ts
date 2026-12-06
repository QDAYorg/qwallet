// One staking operation, ready for the preview both apps show: the transaction, its simulation (analyzeSolana, the
// same check as transfers and swaps), notes and details in words, and the line for the history.
import type { Rpc } from '../rpc'
import { analyzeSolana, type Flag, type SolAnalysis } from './analyze'
import { buildDeactivate, buildStake, buildWithdraw, type BuiltStakeOp, type Validator } from './stake'
import { formatUnits } from './tx'

export type StakeOp = { kind: 'stake'; vote: string; amount: bigint } | { kind: 'deactivate'; stake: string } | { kind: 'withdraw'; stake: string }
export interface StakePlan {
  op: StakeOp
  built: BuiltStakeOp
  analysis: SolAnalysis
  /** preview title */
  title: string
  /** notes for the preview, after the simulation's own flags */
  notes: Flag[]
  details: { label: string; value: string }[]
  /** the history line */
  journalTitle: string
}

const sol = (lamports: bigint) => formatUnits(lamports, 9)
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`
export const validatorLabel = (v: Pick<Validator, 'vote' | 'name'> | undefined, vote: string) => v?.name || short(vote)
export const percentText = (x: number) => `${(x * 100).toFixed(x < 0.1 ? 2 : 1).replace(/\.?0+$/, '')}%`

/** Builds and simulates a staking operation of `owner`. `validator` (for names and yield) is optional. */
export async function planStakeOp(rpc: Rpc, owner: string, op: StakeOp, o: { priority: boolean; validator?: Validator; validatorName?: string }): Promise<StakePlan> {
  const notes: Flag[] = []
  const details: StakePlan['details'] = []
  let built: BuiltStakeOp
  let title: string
  let journalTitle: string
  if (op.kind === 'stake') {
    const b = await buildStake(rpc, { owner, vote: op.vote, amount: op.amount, priority: o.priority })
    built = b
    const name = o.validator?.name || o.validatorName || short(op.vote)
    title = 'SOL staking'
    journalTitle = `Stake ${sol(op.amount)} SOL with ${name}`
    details.push({ label: 'Validator', value: name === short(op.vote) ? op.vote : `${name} (${short(op.vote)})` })
    if (o.validator) details.push({ label: 'Commission', value: `${o.validator.commission}%` })
    if (o.validator?.apy !== undefined) details.push({ label: 'Yield', value: `≈ ${percentText(o.validator.apy)} a year` })
    details.push({ label: 'To stake', value: `${sol(op.amount)} SOL` })
    details.push({ label: 'Account reserve', value: `${sol(b.rentReserve)} SOL, returned on withdrawal` })
    details.push({ label: 'Stake account', value: b.stakeAccount })
    notes.push({ level: 'info', code: 'stake-own', message: 'The SOL moves to a separate stake account. Only this wallet can unstake and withdraw it. The validator does not receive it' })
    notes.push({ level: 'info', code: 'stake-epoch', message: 'Rewards start with the next epoch (about 2 days). You can unstake at any time and withdraw the SOL once the epoch in which you unstaked ends' })
    if (o.validator?.delinquent) notes.push({ level: 'warn', code: 'delinquent', message: 'The validator is not voting right now: no rewards until it is back' })
    if (o.validator && o.validator.commission > 10) notes.push({ level: 'warn', code: 'commission', message: `High validator commission: ${o.validator.commission}% of rewards` })
    if (o.validator?.superminority) notes.push({ level: 'info', code: 'superminority', message: 'This is one of the largest validators: staking with smaller validators is better for the network' })
  } else if (op.kind === 'deactivate') {
    built = await buildDeactivate(rpc, { owner, stake: op.stake, priority: o.priority })
    title = 'Unstake'
    journalTitle = `Unstake ${short(op.stake)}`
    details.push({ label: 'Stake account', value: op.stake })
    if (o.validatorName) details.push({ label: 'Validator', value: o.validatorName })
    notes.push({ level: 'info', code: 'cooldown', message: 'Rewards will stop. You can withdraw the SOL after the current epoch ends (up to 2 or 3 days)' })
  } else {
    built = await buildWithdraw(rpc, { owner, stake: op.stake, priority: o.priority })
    title = 'Withdraw stake'
    journalTitle = `Withdraw ${sol(built.lamports)} SOL from stake`
    details.push({ label: 'Stake account', value: op.stake })
    details.push({ label: 'To wallet', value: `${sol(built.lamports)} SOL` })
    notes.push({ level: 'info', code: 'close', message: 'The stake account will close and all its SOL returns to the wallet' })
  }
  const analysis = await analyzeSolana(rpc, owner, built.message)
  return { op, built, analysis, title, notes, details, journalTitle }
}
