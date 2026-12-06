// Gnosis Pay's balance: the card spends from the person's own Safe on Gnosis Chain, so what is on it is the Safe's
// token balance, read on-chain (one multicall). The history is the Safe's transfers of the card's coin in the last
// ~35 days (two eth_getLogs over 600k blocks, which rpc.gnosischain.com and gateway.fm allow): incoming ones are
// top-ups (and refunds), outgoing ones card payments and withdrawals. Gnosis Pay settles card payments on-chain in
// batches and holds new deposits for its checks, so the app can show a little less to spend than this.
// The Safe's Roles module also caps what the card may take a day on-chain (twice the card limit, docs.gnosispay.com
// concepts/safe/overview): it does not change the balance, so it is not read here.
import { erc20Abi } from 'viem'
import { cardToken, GNOSIS_PAY, type Card, type CardCoin } from './card'
import { logMoves, type Move } from './cardcheck'
import { evmChain } from './evm/chains'
import { client, MULTICALL3 } from './evm/ops'

export const GNOSIS = 100
/** The coins a Gnosis Pay Safe is shown with: the card's three, and xDAI for fees. */
export const GPAY_COINS: CardCoin[] = ['EURe', 'GBPe', 'USDC.e']
export interface SafeBalance {
  symbol: string
  /** contract, or 'native' */
  token: string
  decimals: number
  amount: bigint
}
export interface SafeView {
  /** ms */
  at: number
  /** a contract is deployed at the address (a Safe); false: nothing there, the address is wrong or not deployed */
  deployed: boolean
  balances: SafeBalance[]
  /** the card coin's transfers, newest first */
  moves: Move[]
  /** ms the history covers; 0 when it could not be read */
  span: number
  historyError?: string
}
/** The card's Safe and coin, or null for another kind of card. */
export function gnosisPaySafe(card: Card): { address: `0x${string}`; coin: CardCoin } | null {
  if (card.provider !== GNOSIS_PAY.id) return null
  const d = card.deposits.find((x) => x.net === 'gnosis')
  return d ? { address: d.address.trim() as `0x${string}`, coin: d.coin } : null
}

/** Balances from the multicall's answers (allowFailure), in GPAY_COINS order, the native coin first. */
export function parseSafeBalances(native: bigint, results: { status: string; result?: unknown }[]): SafeBalance[] {
  const out: SafeBalance[] = [{ symbol: 'xDAI', token: 'native', decimals: 18, amount: native }]
  GPAY_COINS.forEach((c, i) => {
    const t = cardToken('gnosis', c)!
    const r = results[i]
    out.push({ symbol: c, token: t.id, decimals: t.decimals, amount: r?.status === 'success' && typeof r.result === 'bigint' ? r.result : 0n })
  })
  return out
}
/** What a moves list adds up to in the last `days`: top-ups and what left. */
export function safeTotals(moves: Move[], now = Date.now(), days = 30): { inn: bigint; out: bigint } {
  let inn = 0n
  let out = 0n
  for (const m of moves) if (now - m.t <= days * 86_400_000) m.dir === 'in' ? (inn += m.amount) : (out += m.amount)
  return { inn, out }
}

/** The Safe's balances and the card coin's recent history, read-only. */
export async function gnosisPayView(safe: `0x${string}`, coin: CardCoin, now = Date.now()): Promise<SafeView> {
  if (!evmChain(GNOSIS)) throw new Error('The Gnosis network is not connected')
  const c = client(GNOSIS)
  const want = cardToken('gnosis', coin)
  if (!want) throw new Error('Gnosis Pay cannot spend this coin')
  const [code, native, results, hist] = await Promise.all([
    c.getCode({ address: safe }),
    c.getBalance({ address: safe }),
    c.multicall({ contracts: GPAY_COINS.map((k) => ({ address: cardToken('gnosis', k)!.id as `0x${string}`, abi: erc20Abi, functionName: 'balanceOf' as const, args: [safe] as const })), allowFailure: true, multicallAddress: MULTICALL3 }),
    logMoves(GNOSIS, want.id, safe, { span: 600_000 }).catch((e: Error) => e)
  ])
  const history = hist instanceof Error ? { moves: [], span: 0, historyError: 'The Safe history cannot be read right now' } : hist
  return { at: now, deployed: !!code && code !== '0x', balances: parseSafeBalances(native, results as any), ...history }
}
