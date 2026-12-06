// Savings on Solana. Stablecoins: Kamino Lend (main market) or Jupiter Lend Earn, whichever pays more now; SOL: JitoSOL
// through a Jupiter swap, back to SOL by the same swap. Kamino and Jupiter Lend build their transactions on their own
// public APIs (the instructions need their SDKs); the wallet takes such a transaction only when the wallet alone signs
// and pays for it and every top-level program is the protocol's own or a system one, puts its own fresh blockhash in,
// simulates it and compares the result with the request: the coin leaves (or comes back) by the exact amount and
// nothing else of the wallet's moves. Sources of the addresses: catalog.ts.
import { getJson, type Rpc } from '../rpc'
import { analyzeSolana, programName, type Flag, type SolAnalysis } from '../sol/analyze'
import { jupOrder, jupTokens, WSOL } from '../sol/jupiter'
import { ATA_PROGRAM, compileMessage, COMPUTE_BUDGET_PROGRAM, decodeMessage, ix, type Instruction, formatUnits, parseTransaction, parseUnits, readU64, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, withBlockhash, type Bytes } from '../sol/tx'
import { fromB64 } from '../bytes'
import { JITOSOL, JUP_LEND_PROGRAM, KAMINO_MAIN, KAMINO_PROGRAM, KAMINO_RESERVES, type SavingsCoin, type SavingsRequest, type SavingsRow, type VenueQuote } from './catalog'
import type { SavingsPlan } from './plan'

export const JUP_LEND_API = 'https://lite-api.jup.ag/lend/v1/earn'
export const KAMINO_API = 'https://api.kamino.finance'
export const JITO_STATS = 'https://kobe.mainnet.jito.network/api/v1/stake_pool_stats'
const LUT_PROGRAM = 'AddressLookupTab1e1111111111111111111111111'
const KAMINO_FARMS = 'FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr'
/** Top-level programs a protocol's transaction may call. */
export const ALLOWED_PROGRAMS: Record<'kamino' | 'jupiter-lend', Set<string>> = {
  kamino: new Set([COMPUTE_BUDGET_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, LUT_PROGRAM, KAMINO_PROGRAM, KAMINO_FARMS]),
  'jupiter-lend': new Set([COMPUTE_BUDGET_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, JUP_LEND_PROGRAM])
}
/** SOL the protocol's accounts may cost on a deposit (Kamino opens a user record, an obligation and a lookup table once). */
export const DEPOSIT_RENT_MAX = 80_000_000n
/** SOL a withdrawal or a swap may cost besides the fee (a token account for what comes back). */
export const SMALL_RENT_MAX = 10_000_000n
/** SOL kept back when "Max" of SOL goes to JitoSOL: the fee and a token account for JitoSOL. */
export const SOL_KEEP = 15_000_000n

/* ---------------- yields ---------------- */
const mem = new Map<string, { at: number; v: unknown }>()
async function kept<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = mem.get(key)
  if (hit && Date.now() - hit.at < ttl) return hit.v as T
  const v = await load()
  mem.set(key, { at: Date.now(), v })
  return v
}

export interface JupLendToken {
  /** the jlToken mint */
  address: string
  assetAddress: string
  decimals: number
  /** 1e4 = 100% */
  totalRate: string
  convertToAssets: string
  asset?: { price?: string; decimals?: number; symbol?: string }
}
export const jupLendTokens = () => kept('jup', 5 * 60_000, () => getJson<JupLendToken[]>(`${JUP_LEND_API}/tokens`, { timeoutMs: 12_000, retries: 1 }))
export const jupLendApy = (t: JupLendToken) => Number(t.totalRate) / 10_000

interface KaminoReserve {
  reserve: string
  liquidityTokenMint: string
  supplyApy: number
}
/** The main market's reserves savings use, by mint; a reserve whose mint is not the expected one is left out. */
export const kaminoReserves = () =>
  kept('kamino', 5 * 60_000, async () => {
    const list = await getJson<any[]>(`${KAMINO_API}/kamino-market/${KAMINO_MAIN}/reserves/metrics`, { timeoutMs: 12_000, retries: 1 })
    const out = new Map<string, KaminoReserve>()
    for (const [mint, reserve] of Object.entries(KAMINO_RESERVES)) {
      const r = list.find((x) => x.reserve === reserve)
      if (r && r.liquidityTokenMint === mint) out.set(mint, { reserve, liquidityTokenMint: mint, supplyApy: Number(r.supplyApy) || 0 })
    }
    return out
  })

/** JitoSOL's yearly yield from Jito's own stats (the last point). */
export function parseJitoApy(json: any): number | undefined {
  const list = json?.apy
  const x = Array.isArray(list) && list.length ? Number(list[list.length - 1]?.data) : NaN
  return Number.isFinite(x) && x > 0 && x < 0.5 ? x : undefined
}
export const jitoApy = () => kept('jito', 60 * 60_000, async () => parseJitoApy(await getJson(JITO_STATS, { timeoutMs: 12_000, retries: 1 }))).catch(() => undefined)

/** The places for a Solana coin with their yields now. */
export async function solanaQuotes(coin: SavingsCoin): Promise<VenueQuote[]> {
  if (coin.asset === 'native') return [{ venue: 'jito', apy: await jitoApy(), ok: true }]
  const [jup, kam] = await Promise.all([jupLendTokens().catch(() => null), kaminoReserves().catch(() => null)])
  const j = jup?.find((t) => t.assetAddress === coin.asset)
  const k = kam?.get(coin.asset)
  return [
    { venue: 'kamino', apy: k?.supplyApy, ok: !!k },
    { venue: 'jupiter-lend', apy: j ? jupLendApy(j) : undefined, ok: !!j }
  ]
}

/* ---------------- what the wallet has in savings ---------------- */
const tokenBalance = async (rpc: Rpc, owner: string, mint: string): Promise<bigint> => {
  const r = await rpc<any>('getTokenAccountsByOwner', [owner, { mint }, { encoding: 'jsonParsed', commitment: 'confirmed' }])
  return (r?.value || []).reduce((n: bigint, a: any) => n + BigInt(a.account?.data?.parsed?.info?.tokenAmount?.amount || '0'), 0n)
}
const SYMBOL: Record<string, string> = { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC', Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT' }
const row = (coin: string, venue: SavingsRow['venue'], symbol: string, amount: string, usd: number, apy: number | undefined, unit: SavingsRow['unit']): SavingsRow => ({ id: `${coin}|${venue}`, coin, venue, family: 'solana', network: 'Solana', symbol, amount, usd, apy, unit })

export async function jupLendRows(owner: string): Promise<SavingsRow[]> {
  const list = await getJson<any[]>(`${JUP_LEND_API}/positions?users=${owner}`, { timeoutMs: 12_000, retries: 1 })
  const out: SavingsRow[] = []
  for (const p of list || []) {
    const mint = p?.token?.assetAddress
    if (!SYMBOL[mint]) continue
    const dec = Number(p.token?.asset?.decimals ?? 6)
    const raw = BigInt(String(p.underlyingAssets || '0'))
    if (raw <= 0n) continue
    const amount = formatUnits(raw, dec)
    out.push(row(`sol:${SYMBOL[mint]}`, 'jupiter-lend', SYMBOL[mint], amount, Number(amount) * (Number(p.token?.asset?.price) || 1), jupLendApy(p.token), { symbol: SYMBOL[mint], decimals: dec, max: amount }))
  }
  return out
}

/** Kamino's collateral per token of a reserve (exchangeRate), the latest day of its metrics. */
async function kaminoRate(reserve: string): Promise<number | undefined> {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  const now = Date.now()
  const r = await getJson<any>(`${KAMINO_API}/kamino-market/${KAMINO_MAIN}/reserves/${reserve}/metrics/history?env=mainnet-beta&start=${day(now - 2 * 86400_000)}&end=${day(now + 86400_000)}`, { timeoutMs: 12_000, retries: 1 }).catch(() => null)
  const h = r?.history
  const x = Array.isArray(h) && h.length ? Number(h[h.length - 1]?.metrics?.exchangeRate) : NaN
  return Number.isFinite(x) && x > 0 ? x : undefined
}
/**
 * Deposits in Kamino's main market of the coins savings use, from obligations without debt (one with a loan is not
 * savings: taking its collateral away could liquidate it). Amount: the collateral over the reserve's exchange rate.
 */
export async function kaminoDeposits(owner: string): Promise<{ mint: string; raw: bigint; usd: number }[]> {
  const list = await getJson<any[]>(`${KAMINO_API}/kamino-market/${KAMINO_MAIN}/users/${owner}/obligations`, { timeoutMs: 12_000, retries: 1 })
  const out: { mint: string; raw: bigint; usd: number }[] = []
  for (const ob of Array.isArray(list) ? list : []) {
    const st = ob?.state || {}
    const debt = (st.borrows || []).some((b: any) => b?.borrowReserve && b.borrowReserve !== SYSTEM_PROGRAM && BigInt(String(b.borrowedAmountSf || '0')) > 0n)
    if (debt) continue
    for (const d of st.deposits || []) {
      const mint = Object.keys(KAMINO_RESERVES).find((m) => KAMINO_RESERVES[m] === d?.depositReserve)
      if (!mint) continue
      const coll = Number(d.depositedAmount || 0)
      if (!(coll > 0)) continue
      const rate = await kaminoRate(d.depositReserve)
      const usd = Number(BigInt(String(d.marketValueSf || '0'))) / 2 ** 60
      const raw = rate ? BigInt(Math.floor(coll / rate)) : BigInt(Math.floor(usd * 1e6))
      if (raw > 0n) out.push({ mint, raw, usd })
    }
  }
  return out
}
export async function kaminoRows(owner: string): Promise<SavingsRow[]> {
  const [deps, res] = await Promise.all([kaminoDeposits(owner), kaminoReserves().catch(() => new Map<string, KaminoReserve>())])
  return deps.map((d) => {
    const amount = formatUnits(d.raw, 6)
    return row(`sol:${SYMBOL[d.mint]}`, 'kamino', SYMBOL[d.mint], amount, d.usd || Number(amount), res.get(d.mint)?.supplyApy, { symbol: SYMBOL[d.mint], decimals: 6, max: amount })
  })
}

export async function jitoRows(rpc: Rpc, owner: string): Promise<SavingsRow[]> {
  const bal = await tokenBalance(rpc, owner, JITOSOL)
  if (bal <= 0n) return []
  const [px, apy] = await Promise.all([jupTokens(`${JITOSOL},${WSOL}`).catch(() => []), jitoApy()])
  const p = (m: string) => px.find((t) => t.id === m)?.usdPrice
  const j = p(JITOSOL)
  const s = p(WSOL)
  const units = formatUnits(bal, 9)
  const inSol = j && s ? (Number(units) * j) / s : Number(units)
  return [row('sol:SOL', 'jito', 'SOL', String(Number(inSol.toFixed(9))), j ? Number(units) * j : 0, apy, { symbol: 'JitoSOL', decimals: 9, max: units })]
}

/* ---------------- checking a transaction ---------------- */
export type SolStep = 'deposit' | 'withdraw' | 'swap-in' | 'swap-out'
/**
 * What a savings transaction may do to the wallet, from its simulation. `mint` is the coin (USDC, USDT) and `receipt`
 * the protocol's token (jlUSDC; Kamino has none). deposit: the coin leaves by `amount` (never more, a rounding unit less), the receipt (if any)
 * comes; withdraw: the coin comes back (at least `amount` less rounding unless it is everything), the receipt leaves.
 * swap-in: SOL leaves (amount plus a token account at most), at least `minOut` JitoSOL comes; swap-out: exactly `amount`
 * JitoSOL leaves, at least `minOut` SOL comes back less a token account. Wrapped SOL counts as SOL. Nothing else of
 * the wallet's may move.
 */
export function checkSolSavings(step: SolStep, a: SolAnalysis, p: { mint: string; receipt?: string; amount: bigint; max?: boolean; minOut?: bigint }): Flag[] {
  if (a.error) return []
  const bad = (what: string): Flag[] => [{ level: 'block', code: 'savings-sim', message: `The simulation does not match what the wallet built: ${what}. Signing canceled` }]
  const tok = (m?: string) => (m ? a.tokens.filter((t) => t.mint === m).reduce((n, t) => n + t.delta, 0n) : 0n)
  const sol = a.solDelta + tok(WSOL)
  const others = a.tokens.filter((t) => t.delta !== 0n && t.mint !== p.mint && t.mint !== p.receipt && t.mint !== WSOL)
  if (others.length) return bad('other tokens change')
  if (step === 'deposit') {
    // never more than asked; Kamino rounds the collateral down and may take a unit or two less
    const out = -tok(p.mint)
    if (out > p.amount || out < p.amount - p.amount / 1_000_000n - 2n) return bad('the wrong amount leaves the wallet')
    if (p.receipt && tok(p.receipt) <= 0n) return bad('the deposit token does not arrive')
    return sol >= -DEPOSIT_RENT_MAX ? [] : bad('extra SOL leaves the wallet')
  }
  if (step === 'withdraw') {
    const got = tok(p.mint)
    if (got <= 0n) return bad('the coins do not come back')
    if (!p.max && got < p.amount - p.amount / 1_000_000n - 2n) return bad('less than the amount comes back')
    if (p.receipt && tok(p.receipt) >= 0n) return bad('the deposit token is not debited')
    return sol >= -SMALL_RENT_MAX ? [] : bad('extra SOL leaves the wallet')
  }
  if (step === 'swap-in') {
    if (sol > -p.amount + SMALL_RENT_MAX || sol < -p.amount - SMALL_RENT_MAX) return bad('the wrong amount of SOL leaves the wallet')
    return tok(JITOSOL) >= (p.minOut ?? 1n) ? [] : bad('less JitoSOL arrives than promised')
  }
  if (tok(JITOSOL) !== -p.amount) return bad('the wrong amount of JitoSOL leaves the wallet')
  return sol >= (p.minOut ?? 1n) - SMALL_RENT_MAX ? [] : bad('less SOL comes back than promised')
}

/**
 * A protocol's transaction the wallet alone signs and pays for, calling only allowed programs: its message with a
 * fresh blockhash, or an error saying what is wrong.
 */
export function acceptProtocolTx(b64: string, owner: string, allowed: Set<string>, blockhash: string, ata?: { mint: string; tokenProgram: string }): Bytes {
  const { message } = parseTransaction(fromB64(b64))
  const m = decodeMessage(message)
  if (m.numRequiredSignatures !== 1 || m.accountKeys[0] !== owner) throw new Error('Only this wallet may sign the protocol transaction')
  for (const ins of m.instructions) {
    const pid = m.accountKeys[ins.programIdIndex]
    if (pid === undefined || !allowed.has(pid)) throw new Error(`The protocol calls an unknown program ${pid ? programName(pid) || pid.slice(0, 4) + '…' : '?'}: signing canceled`)
  }
  if (!ata) return withBlockhash(message, blockhash)
  // Jupiter Lend expects the token account of what comes back to exist: the wallet adds its own idempotent creation
  // in front and compiles the message again (only a message without lookup tables can be taken apart this way)
  if (m.lookups.length) throw new Error('The protocol sent a transaction the wallet cannot complete')
  const ixs: Instruction[] = m.instructions.map((i) => ({ programId: m.accountKeys[i.programIdIndex], keys: i.accounts.map((k) => ({ pubkey: m.accountKeys[k], isSigner: m.isSigner(k), isWritable: m.isWritable(k) })), data: i.data }))
  const budget = ixs.filter((i) => i.programId === COMPUTE_BUDGET_PROGRAM)
  return compileMessage(owner, [...budget, ix.createAtaIdempotent(owner, owner, ata.mint, ata.tokenProgram), ...ixs.filter((i) => i.programId !== COMPUTE_BUDGET_PROGRAM)], blockhash)
}

/* ---------------- the protocol's request and its main instruction ---------------- */
/** Anchor discriminators: sha256("global:<name>")[0..8]. */
export const DISC = {
  jupDeposit: 'f223c68952e1f2b6',
  jupWithdraw: 'b712469c946da122',
  jupRedeem: 'b80c569546c461e1',
  /** deposit_reserve_liquidity_and_obligation_collateral(_v2) */
  kaminoDeposit: ['81c70402de271a2e', 'd8e0bf1bcc9766af'],
  /** withdraw_obligation_collateral_and_redeem_reserve_collateral(_v2): its amount is in collateral, not checked */
  kaminoWithdraw: ['4b5d5ddc2296dac4', 'eb34779895c51407']
}
/** The instruction the protocol's transaction must contain: its program, discriminators and, where known, the u64 after them. */
export interface MainIx {
  program: string
  disc: string[]
  amount?: bigint
}
export interface LendCall {
  url: string
  json: Record<string, string>
  /** what the coin moves by (a whole withdrawal: an estimate) */
  amount: bigint
  max: boolean
  ix: MainIx
}
/**
 * Jupiter Lend Earn: deposit and withdraw take the coin in base units; everything is a redeem of all the shares
 * (jlTokens), so nothing stays behind.
 */
export function jupLendCall(req: SavingsRequest, owner: string, mint: string, decimals: number, h: { shares: bigint; convertToAssets: bigint; shareDecimals: number }): LendCall {
  const ix = (disc: string, amount: bigint): MainIx => ({ program: JUP_LEND_PROGRAM, disc: [disc], amount })
  if (req.op === 'deposit') {
    const amount = parseUnits(req.amount, decimals)
    return { url: `${JUP_LEND_API}/deposit`, json: { asset: mint, signer: owner, amount: amount.toString() }, amount, max: false, ix: ix(DISC.jupDeposit, amount) }
  }
  if (req.amount === 'max') return { url: `${JUP_LEND_API}/redeem`, json: { asset: mint, signer: owner, shares: h.shares.toString() }, amount: (h.shares * h.convertToAssets) / 10n ** BigInt(h.shareDecimals), max: true, ix: ix(DISC.jupRedeem, h.shares) }
  const amount = parseUnits(req.amount, decimals)
  return { url: `${JUP_LEND_API}/withdraw`, json: { asset: mint, signer: owner, amount: amount.toString() }, amount, max: false, ix: ix(DISC.jupWithdraw, amount) }
}
/** Kamino's transaction API takes the amount in coin units ("2.5"); everything is what the obligation holds. */
export function kaminoCall(req: SavingsRequest, owner: string, reserve: string, decimals: number, held: bigint): LendCall {
  const deposit = req.op === 'deposit'
  const max = !deposit && req.amount === 'max'
  const amount = max ? held : parseUnits(req.amount, decimals)
  return {
    url: `${KAMINO_API}/ktx/klend/${deposit ? 'deposit' : 'withdraw'}`,
    json: { wallet: owner, market: KAMINO_MAIN, reserve, amount: formatUnits(amount, decimals) },
    amount,
    max,
    ix: deposit ? { program: KAMINO_PROGRAM, disc: DISC.kaminoDeposit, amount } : { program: KAMINO_PROGRAM, disc: DISC.kaminoWithdraw }
  }
}
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
/** Blocks a protocol transaction without its main instruction, or whose amount there is not the one asked. */
export function instructionFlags(message: Bytes, want: MainIx): Flag[] {
  const m = decodeMessage(message)
  const mine = m.instructions.filter((i) => m.accountKeys[i.programIdIndex] === want.program && want.disc.includes(hex(i.data.slice(0, 8))))
  const ok = mine.length === 1 && (want.amount === undefined || (mine[0].data.length >= 16 && readU64(mine[0].data, 8) === want.amount))
  return ok ? [] : [{ level: 'block', code: 'savings-ix', message: 'The protocol built the wrong operation or the wrong amount. Signing canceled' }]
}

/* ---------------- one step, ready for the preview ---------------- */
const post = (url: string, body: unknown) => getJson<any>(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), timeoutMs: 20_000, retries: 0 })
const trim = (s: string) => (s.includes('.') ? s.replace(/(\.\d{0,6})\d*$/, '$1').replace(/0+$/, '').replace(/\.$/, '') : s)
export const solSavingsMax = (balance: bigint) => (balance > SOL_KEEP ? balance - SOL_KEEP : 0n)

export async function solanaPlan(req: SavingsRequest, coin: SavingsCoin, owner: string, rpc: Rpc, now = Date.now()): Promise<SavingsPlan> {
  const base = { req, network: 'Solana', family: 'solana' as const, symbol: coin.symbol, venue: req.venue, expiresAt: now + 60_000 }
  const fresh = async () => rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>('getLatestBlockhash', [{ commitment: 'confirmed' }]).then((r) => r.value)
  const done = (message: Bytes, an: SolAnalysis, flags: Flag[], x: { title: string; journalTitle: string; details: SavingsPlan['details']; lastValidBlockHeight?: number; jupiter?: { requestId: string; tx: Bytes } }): SavingsPlan => {
    const all = [...an.flags, ...flags]
    const blocked = all.some((f) => f.level === 'block')
    return { ...base, title: x.title, journalTitle: x.journalTitle, details: x.details, flags: all, changes: [], solAnalysis: an, fee: `${formatUnits(an.fee, 9)} SOL`, sign: blocked ? undefined : { family: 'solana', message, lastValidBlockHeight: x.lastValidBlockHeight, jupiter: x.jupiter } }
  }

  if (req.venue === 'jito') {
    if (coin.asset !== 'native') throw new Error('Only SOL can be saved through Jito')
    const deposit = req.op === 'deposit'
    let amount: bigint
    if (deposit) amount = parseUnits(req.amount, 9)
    else {
      const bal = await tokenBalance(rpc, owner, JITOSOL)
      amount = req.amount === 'max' ? bal : parseUnits(req.amount, 9)
      if (amount > bal) throw new Error(`The wallet has ${trim(formatUnits(bal, 9))} JitoSOL: less than the amount`)
    }
    if (amount <= 0n) throw new Error('The amount must be greater than zero')
    const order = await jupOrder({ inputMint: deposit ? WSOL : JITOSOL, outputMint: deposit ? JITOSOL : WSOL, amount, taker: owner, slippageBps: 30 })
    const tx = fromB64(order.transaction!)
    const { message } = parseTransaction(tx)
    const m = decodeMessage(message)
    const idx = m.accountKeys.indexOf(owner)
    if (idx < 0 || idx >= m.numRequiredSignatures) throw new Error('The transaction is not signed by this wallet')
    const an = await analyzeSolana(rpc, owner, message)
    const minOut = BigInt(order.otherAmountThreshold || order.outAmount || '0')
    const flags = checkSolSavings(deposit ? 'swap-in' : 'swap-out', an, { mint: deposit ? WSOL : JITOSOL, receipt: deposit ? JITOSOL : undefined, amount, minOut })
    if (Number(order.priceImpactPct || 0) > 0.005) flags.push({ level: 'warn', code: 'impact', message: `The swap loses ${(Number(order.priceImpactPct) * 100).toFixed(2)}% to price impact` })
    const apy = await jitoApy()
    return {
      ...done(message, an, flags, {
        title: deposit ? 'To savings' : 'Withdraw from savings',
        journalTitle: deposit ? `${trim(formatUnits(amount, 9))} SOL to savings (JitoSOL)` : `${trim(formatUnits(amount, 9))} JitoSOL to SOL`,
        details: [
          { label: deposit ? 'To' : 'From', value: 'JitoSOL, Jito staking' },
          { label: 'Swap', value: `Jupiter, minimum ${trim(formatUnits(minOut, 9))} ${deposit ? 'JitoSOL' : 'SOL'}` },
          ...(deposit && apy !== undefined ? [{ label: 'Yield', value: `≈ ${(apy * 100).toFixed(2)}% a year` }] : [])
        ],
        jupiter: { requestId: order.requestId, tx }
      }),
      expiresAt: now + 40_000
    }
  }

  const mint = coin.asset
  const venue = req.venue
  if (venue !== 'kamino' && venue !== 'jupiter-lend') throw new Error('Unknown savings option')
  let call: LendCall
  let receipt: string | undefined
  if (venue === 'jupiter-lend') {
    const t = (await jupLendTokens()).find((x) => x.assetAddress === mint)
    if (!t) throw new Error('Jupiter Lend does not accept this coin')
    receipt = t.address
    const shares = req.op === 'deposit' ? 0n : await tokenBalance(rpc, owner, t.address)
    if (req.op !== 'deposit' && shares <= 0n) throw new Error('You have none of this coin in Jupiter Lend')
    call = jupLendCall(req, owner, mint, coin.decimals, { shares, convertToAssets: BigInt(t.convertToAssets), shareDecimals: t.decimals })
  } else {
    const res = (await kaminoReserves()).get(mint)
    if (!res) throw new Error('Kamino does not accept this coin')
    const held = req.op === 'deposit' ? 0n : (await kaminoDeposits(owner)).filter((d) => d.mint === mint).reduce((n, d) => n + d.raw, 0n)
    if (req.op !== 'deposit' && held <= 0n) throw new Error('You have none of this coin in Kamino')
    call = kaminoCall(req, owner, res.reserve, coin.decimals, held)
    if (call.amount > held && req.op !== 'deposit') throw new Error(`You have ${trim(formatUnits(held, coin.decimals))} ${coin.symbol} in Kamino: less than the amount`)
  }
  const { amount, max } = call
  if (amount <= 0n) throw new Error('The amount must be greater than zero')
  const [got, bh] = await Promise.all([post(call.url, call.json), fresh()])
  if (!got?.transaction) throw new Error(`${venue === 'kamino' ? 'Kamino' : 'Jupiter Lend'} did not build the transaction${got?.message ? `: ${String(got.message).slice(0, 120)}` : ''}`)
  // Jupiter Lend: the token account of what comes back (jlToken on a deposit, the coin on a withdrawal)
  let ata: { mint: string; tokenProgram: string } | undefined
  if (venue === 'jupiter-lend') {
    const back = req.op === 'deposit' ? receipt! : mint
    const info = await rpc<any>('getAccountInfo', [back, { encoding: 'base64', commitment: 'confirmed' }])
    const tokenProgram = info?.value?.owner
    if (tokenProgram !== TOKEN_PROGRAM && tokenProgram !== TOKEN_2022_PROGRAM) throw new Error('Could not read the Jupiter Lend token')
    ata = { mint: back, tokenProgram }
  }
  const message = acceptProtocolTx(got.transaction, owner, ALLOWED_PROGRAMS[venue], bh.blockhash, ata)
  const an = await analyzeSolana(rpc, owner, message)
  const flags = [...instructionFlags(message, call.ix), ...checkSolSavings(req.op === 'deposit' ? 'deposit' : 'withdraw', an, { mint, receipt, amount, max })]
  const name = venue === 'kamino' ? 'Kamino Lend' : 'Jupiter Lend'
  const apy = venue === 'kamino' ? (await kaminoReserves()).get(mint)?.supplyApy : jupLendApy((await jupLendTokens()).find((x) => x.assetAddress === mint)!)
  const ui = trim(formatUnits(amount, coin.decimals))
  return done(message, an, flags, {
    title: req.op === 'deposit' ? 'To savings' : 'Withdraw from savings',
    journalTitle: req.op === 'deposit' ? `${ui} ${coin.symbol} to savings (${name})` : `${max ? 'All' : ui} ${coin.symbol} from savings (${name})`,
    details: [{ label: req.op === 'deposit' ? 'To' : 'From', value: name }, ...(req.op === 'deposit' && apy !== undefined ? [{ label: 'Yield', value: `≈ ${(apy * 100).toFixed(2)}% a year` }] : [])],
    lastValidBlockHeight: bh.lastValidBlockHeight
  })
}
