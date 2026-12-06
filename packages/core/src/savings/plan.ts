// One savings step as both apps show it before signing. Type imports only.
import type { EvmAnalysis, EvmTx } from '../evm/ops'
import type { Flag, SolAnalysis } from '../sol/analyze'
import type { Bytes } from '../sol/tx'
import type { SavingsRequest, SavingsVenue } from './catalog'

export type SavingsSign =
  | { family: 'evm'; tx: EvmTx; analysis: EvmAnalysis }
  /** a Solana message the wallet signs alone; `jupiter`: a swap Jupiter lands itself (/execute) */
  | { family: 'solana'; message: Bytes; lastValidBlockHeight?: number; jupiter?: { requestId: string; tx: Bytes } }

export interface SavingsPlan {
  req: SavingsRequest
  venue: SavingsVenue
  title: string
  network: string
  family: 'evm' | 'solana'
  chainId?: number
  /** EVM: what the wallet gives and gets, signed UI units; Solana: from solAnalysis (the app names the tokens) */
  changes: { symbol: string; amount: string }[]
  solAnalysis?: SolAnalysis
  fee: string
  flags: Flag[]
  details: { label: string; value: string }[]
  journalTitle: string
  symbol: string
  /** missing when the step is blocked */
  sign?: SavingsSign
  /** the step after this one lands (the deposit after its approval, the unwrap after a withdrawal) */
  next?: SavingsRequest
  step?: { n: number; of: number }
  expiresAt: number
}
