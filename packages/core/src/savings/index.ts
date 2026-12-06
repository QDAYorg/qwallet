// Savings for both apps: what is in savings and where a deposit would go now (savingsView), one step of a deposit
// or a withdrawal ready for the preview (planSavings), and signing + sending it (sendSavings). The apps add the
// fingerprint, the preview window and the history; they never build or change a transaction themselves.
import { toB64 } from '../bytes'
import { signAndSendEvm, waitEvm } from '../evm/ops'
import { solSign } from '../keys'
import type { Rpc } from '../rpc'
import { jupExecute } from '../sol/jupiter'
import { confirmSol, sendSolKnown, wireTx } from '../sol/transfer'
import { b58, decodeMessage, parseTransaction, serializeTransaction } from '../sol/tx'
import { aaveNativeMax, aavePlan, aaveReserves, aaveRows } from './aave'
import { AAVE_MARKETS, perDayOf, pickVenue, SAVINGS_COINS, savingsCoin, type SavingsOffer, type SavingsRequest, type SavingsRow, type SavingsView, type VenueQuote } from './catalog'
import type { SavingsPlan } from './plan'
import { jitoRows, jupLendRows, kaminoRows, solanaQuotes, solanaPlan, solSavingsMax } from './solana'

export * from './catalog'
export type { SavingsPlan, SavingsSign } from './plan'

export interface SavingsCtx {
  sol?: string
  evm?: `0x${string}`
  /** Solana mainnet node */
  rpc: Rpc
}

/** Everything in savings and the place for a deposit of each coin. Places that do not answer are listed in `failed`. */
export async function savingsView(ctx: SavingsCtx): Promise<SavingsView> {
  const failed: string[] = []
  const soft = async <T>(name: string, p: Promise<T[]>): Promise<T[]> => p.catch(() => (failed.push(name), [] as T[]))
  const jobs: Promise<SavingsRow[]>[] = []
  if (ctx.sol) jobs.push(soft('Kamino', kaminoRows(ctx.sol)), soft('Jupiter Lend', jupLendRows(ctx.sol)), soft('Jito', jitoRows(ctx.rpc, ctx.sol)))
  if (ctx.evm) for (const m of AAVE_MARKETS) jobs.push(soft(`Aave ${m.network}`, aaveRows(m, ctx.evm)))
  const rows = (await Promise.all(jobs)).flat().sort((a, b) => b.usd - a.usd)
  const offers: Record<string, SavingsOffer> = {}
  const quote = async (coinKey: string, q: Promise<VenueQuote[]>) => {
    const best = pickVenue(await q.catch(() => []))
    if (best) offers[coinKey] = { coin: coinKey, venue: best.venue, apy: best.apy }
  }
  await Promise.all(
    SAVINGS_COINS.filter((c) => (c.family === 'solana' ? !!ctx.sol : !!ctx.evm)).map((c) => quote(c.key, c.family === 'solana' ? solanaQuotes(c) : evmQuotes(c.chainId!, c.asset)))
  )
  return { rows, offers, total: rows.reduce((n, r) => n + r.usd, 0), perDay: perDayOf(rows), failed }
}

async function evmQuotes(chainId: number, asset: string): Promise<VenueQuote[]> {
  const m = AAVE_MARKETS.find((x) => x.chainId === chainId)!
  const r = (await aaveReserves(m)).get((asset === 'native' ? m.wrapped.address : asset).toLowerCase())
  return [{ venue: 'aave', apy: r?.apy, ok: !!r && r.active && !r.frozen && !r.paused }]
}

/** The most of a coin "Max" puts in: native coins keep the fees back. `balance` in base units. */
export async function savingsMax(coinKey: string, balance: bigint): Promise<bigint> {
  const c = savingsCoin(coinKey)
  if (!c || c.asset !== 'native') return balance
  return c.family === 'solana' ? solSavingsMax(balance) : aaveNativeMax(c.chainId!, balance)
}

/** Builds and checks one step. A plan without `sign` is blocked: its flags say why. */
export async function planSavings(req: SavingsRequest, ctx: SavingsCtx): Promise<SavingsPlan> {
  const coin = savingsCoin(req.coin)
  if (!coin) throw new Error('This coin cannot go into savings')
  if (!coin.venues.includes(req.venue)) throw new Error('This option is not for this coin')
  if (coin.family === 'evm') {
    if (!ctx.evm) throw new Error('This wallet has no EVM address')
    return aavePlan(req, coin, ctx.evm)
  }
  if (!ctx.sol) throw new Error('This wallet has no Solana address')
  return solanaPlan(req, coin, ctx.sol, ctx.rpc)
}

export interface SavingsKeys {
  evm?: Uint8Array
  sol?: { key: Uint8Array; address: string }
}
/** Signs and sends a plan; `wait` follows it until it is in a block. EVM: a lost answer is EvmSendUnknownError. */
export async function sendSavings(plan: SavingsPlan, keys: SavingsKeys, rpc: Rpc): Promise<{ hash: string; wait: () => Promise<'confirmed' | 'failed' | 'expired'>; error?: string }> {
  const s = plan.sign
  if (!s) throw new Error('The operation is blocked')
  if (s.family === 'evm') {
    if (!keys.evm?.length) throw new Error('No EVM key')
    const hash = await signAndSendEvm(keys.evm, s.tx, s.analysis)
    return { hash, wait: () => waitEvm(s.tx.chainId, hash) }
  }
  const k = keys.sol
  if (!k) throw new Error('No Solana key')
  if (s.jupiter) {
    const { signatures, message } = parseTransaction(s.jupiter.tx)
    const m = decodeMessage(message)
    const idx = m.accountKeys.indexOf(k.address)
    if (idx < 0 || idx >= m.numRequiredSignatures) throw new Error('The transaction is not signed by this wallet')
    const sigs = Array.from({ length: m.numRequiredSignatures }, (_, i) => signatures[i] || new Uint8Array(64))
    sigs[idx] = solSign(message, k.key)
    const r = await jupExecute(toB64(serializeTransaction(sigs, message)), s.jupiter.requestId)
    const hash = r.signature || b58.encode(sigs[idx])
    const st = r.status === 'Success' ? 'confirmed' : 'failed'
    return { hash, wait: async () => st, error: st === 'failed' ? r.error || 'the swap failed' : undefined }
  }
  if (decodeMessage(s.message).accountKeys[0] !== k.address) throw new Error('The transaction is not signed by this wallet')
  const sig = solSign(s.message, k.key)
  const tx = wireTx([sig], s.message)
  const signature = b58.encode(sig)
  // a lost answer is not a failure: confirmSol re-sends the same bytes until the blockhash expires
  await sendSolKnown(rpc, tx, signature)
  return { hash: signature, wait: () => confirmSol(rpc, tx, signature, s.lastValidBlockHeight).then((r) => r.status) }
}
