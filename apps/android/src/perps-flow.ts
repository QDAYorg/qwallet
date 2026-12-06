// «Perps» (Hyperliquid perps) on Android without the screens: the account of the active wallet's EVM address, the
// agent key that signs orders, withdrawals and agent approval with the main key, and the one-tap deposit. The core
// builds and signs (core/hyperliquid). Nothing here runs on its own: only a button does.
//
// Keys: orders, cancels and leverage are signed by the agent (an API wallet the phone generated, approved once with
// approveAgent by the main key under the fingerprint; it can trade but cannot withdraw). Withdrawals, approving and
// revoking the agent always use the main key with the fingerprint.
// Docs: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets
import { erc20Abi } from 'viem'
import { analyzeEvm, client, confirmSol, EvmSendUnknownError, evmChain, formatUnits, parseUnits, sendSolKnown, signAndSendEvm, signRefusal, solSign, transferTx, waitEvm, wipe, type EvmTx, type Keys } from '@qwallet/core'
import { planSolSwap, planSwap, sendSolSwap, type PlanInput } from '@qwallet/core/evm/swapflow'
import type { SwapToken } from '@qwallet/core/evm/swapTokens'
import { ARB_CHAIN, ARB_USDC, AGENT_NAME, depositRoute, HL_BRIDGE, HlError, leverageAction, loadAccount, loadAgents, MIN_DEPOSIT, newAgentKey, sendApproveAgent, sendL1, sendWithdraw, SOL_USDC, cancelAction, type DepositRoute, type HlAccount, type UsdcSource } from '@qwallet/core/hyperliquid'
import { cacheOwner, type CacheOwner } from '@qwallet/core/viewcache'
import { vc } from './cache'
import { kickBridges } from './evmswap-flow'
import { deleteAgent, readAgent, saveAgent } from './keystore'
import { activeRow, journal, journalSet, solRpc, withKeys, type Asset, type JournalEntry, type Store } from './wallet'

const rid = () => Math.random().toString(36).slice(2) + Date.now().toString(36)
const lower = (a: string) => a.toLowerCase()

/** The Hyperliquid account: the active wallet's own EVM address, mainnet only. */
export const perpsUser = (s: Store): `0x${string}` | null => (s.settings.mainnet && s.evm && /^0x[0-9a-fA-F]{40}$/.test(s.evm) ? (s.evm as `0x${string}`) : null)
export const perpsOwner = (s: Store): CacheOwner | null => (perpsUser(s) ? cacheOwner([perpsUser(s)], true) : null)
/** Why this wallet cannot trade (a watched address, a Solana-only key), or null. */
export const perpsRefusal = (s: Store) => signRefusal(activeRow(s), 'evm')

/* ---------------- the line on Home and DeFi ---------------- */
export interface PerpsSummary {
  accountValue: number
  upnl: number
  positions: number
}
const summaryOf = (a: HlAccount): PerpsSummary => ({ accountValue: a.accountValue, upnl: a.upnl, positions: a.positions.length })
let sumRun: { user: string; p: Promise<PerpsSummary> } | null = null
/** Home and DeFi share one request; the answer is kept for the next start. */
export function loadSummary(s: Store): Promise<PerpsSummary> {
  const user = perpsUser(s)
  if (!user) return Promise.reject(new Error('No EVM address'))
  if (sumRun?.user === user) return sumRun.p
  const p = loadAccount(user)
    .then(summaryOf)
    .then((v) => (void vc.write('perps-sum', perpsOwner(s)!, v), v))
    .finally(() => void (sumRun?.p === p && (sumRun = null)))
  sumRun = { user, p }
  return p
}
export const keepSummary = (s: Store, a: HlAccount) => {
  const o = perpsOwner(s)
  if (o) void vc.write('perps-sum', o, summaryOf(a))
}

/* ---------------- the agent ---------------- */
export class NoAgent extends Error {
  constructor() {
    super('Confirm trading first')
  }
}
/** agents seen approved on Hyperliquid in this session */
const approved = new Set<string>()

/** 'ready': the stored agent is approved; 'none': there is none (or Hyperliquid no longer knows it: it expired or was replaced). */
export async function agentStatus(user: string): Promise<'ready' | 'none'> {
  const a = await readAgent(user)
  if (!a) return 'none'
  wipe(a.key)
  const addr = lower(a.address)
  if (approved.has(addr)) return 'ready'
  try {
    const list = await loadAgents(user)
    if (list.some((x) => x.address === addr)) {
      approved.add(addr)
      return 'ready'
    }
    return 'none'
  } catch {
    return 'ready' // the network did not answer: the order itself will say if the agent is gone
  }
}

/** First trade: a new agent key, approved by the main key (fingerprint), kept in secure storage. */
export async function enableTrading(s: Store) {
  const user = perpsUser(s)
  if (!user) throw new Error('No EVM address')
  const refusal = perpsRefusal(s)
  if (refusal) throw new Error(refusal)
  await withKeys('Turn on trading', async (k) => {
    if (lower(k.evm.address) !== lower(user)) throw new Error('The key does not match the address')
    const agent = newAgentKey()
    try {
      await sendApproveAgent(k.evm.key, agent.address)
      await saveAgent(user, agent.key, agent.address)
      approved.add(lower(agent.address))
    } finally {
      wipe(agent.key)
    }
  })
}

/**
 * Revoke: the name's slot is given to a fresh address whose key is dropped at once (approving under the same name
 * deregisters the previous agent), and the stored key is deleted. Main key, fingerprint.
 */
export async function revokeTrading(s: Store) {
  const user = perpsUser(s)
  if (!user) return
  await withKeys('Turn off the trading key', async (k) => {
    if (lower(k.evm.address) !== lower(user)) throw new Error('The key does not match the address')
    const junk = newAgentKey()
    wipe(junk.key)
    await sendApproveAgent(k.evm.key, junk.address, { name: AGENT_NAME })
  })
  await deleteAgent(user)
  approved.clear()
}

async function withAgent<T>(user: string, fn: (key: Uint8Array) => Promise<T>): Promise<T> {
  const a = await readAgent(user)
  if (!a) throw new NoAgent()
  try {
    return await fn(a.key)
  } catch (e) {
    // Hyperliquid no longer knows the agent (expired, pruned, replaced elsewhere): approve a new one
    if (e instanceof HlError && /does not exist|not.*approved|agent/i.test(e.message)) {
      approved.delete(lower(a.address))
      throw new NoAgent()
    }
    throw e
  } finally {
    wipe(a.key)
  }
}
/** An order, cancel or leverage action signed by the agent (no fingerprint). */
export const trade = (user: string, action: Parameters<typeof sendL1>[1]) => withAgent(user, (k) => sendL1(k, action))
export const setLeverage = (user: string, asset: number, cross: boolean, leverage: number) => trade(user, leverageAction(asset, cross, leverage))
export const cancelOrders = (user: string, list: { asset: number; oid: number }[]) => trade(user, cancelAction(list))

/* ---------------- withdrawal ---------------- */
/** withdraw3 to the wallet's own address on Arbitrum: main key, fingerprint. Journals it. */
export async function withdraw(s: Store, amount: string) {
  const user = perpsUser(s)
  if (!user) throw new Error('No EVM address')
  const refusal = perpsRefusal(s)
  if (refusal) throw new Error(refusal)
  const account = await withKeys(`Withdraw $${amount}`, async (k) => {
    if (lower(k.evm.address) !== lower(user)) throw new Error('The key does not match the address')
    await sendWithdraw(k.evm.key, user, amount)
    return k.account
  })
  await journal({ id: rid(), t: Date.now(), account, kind: 'send', chain: 'evm', network: 'Arbitrum', assets: [{ symbol: 'USDC', chain: 'evm', chainId: ARB_CHAIN }], title: `Withdrawal from Hyperliquid · ${amount} USDC`, to: user, status: 'confirmed' })
}

/* ---------------- deposit ---------------- */
/** The wallet's USDC (native, by address) on its EVM networks and Solana. */
export function usdcSources(assets: Asset[]): UsdcSource[] {
  const out: UsdcSource[] = []
  for (const a of assets) {
    if (a.symbol !== 'USDC' || !(Number(a.ui) > 0)) continue
    if (a.chain === 'solana' && a.id === SOL_USDC) out.push({ chain: 'solana', token: a.id, amount: Number(a.ui) })
    else if (a.chain === 'evm' && a.chainId) {
      const usdc = evmChain(a.chainId)?.tokens.find((t) => t.symbol === 'USDC')
      if (usdc && lower(usdc.address) === lower(a.id)) out.push({ chain: 'evm', chainId: a.chainId, token: a.id, amount: Number(a.ui) })
    }
  }
  return out
}
export const routeOf = (assets: Asset[], amount: number): DepositRoute => depositRoute(amount, usdcSources(assets))

export interface DepositJob {
  amount: string
  phase: 'run' | 'done' | 'fail'
  text: string
}
let job: DepositJob | null = null
const subs = new Set<(j: DepositJob | null) => void>()
const setJob = (j: DepositJob | null) => ((job = j), subs.forEach((f) => f(j)))
export const depositJob = () => job
export function onDepositJob(f: (j: DepositJob | null) => void) {
  subs.add(f)
  return () => void subs.delete(f)
}
export const clearDepositJob = () => job?.phase !== 'run' && setJob(null)

const ARB_USDC_TOKEN: SwapToken = { chain: 'evm', chainId: ARB_CHAIN, id: ARB_USDC, symbol: 'USDC', decimals: 6 }
const arbUsdc = (owner: `0x${string}`) => client(ARB_CHAIN).readContract({ address: ARB_USDC, abi: erc20Abi, functionName: 'balanceOf', args: [owner] }) as Promise<bigint>
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const blockOf = (flags: { level: string; message: string }[]) => flags.find((f) => f.level === 'block')?.message

/** The bridge transfer: USDC from the wallet's own Arbitrum address to Hyperliquid's bridge, simulated first. */
async function bridgeTx(user: `0x${string}`, raw: bigint): Promise<{ tx: EvmTx; an: Awaited<ReturnType<typeof analyzeEvm>> }> {
  const tx = transferTx(ARB_CHAIN, user, HL_BRIDGE, ARB_USDC, formatUnits(raw, 6), 6)
  const an = await analyzeEvm(tx)
  const block = blockOf(an.flags)
  // "газ" is Russian for gas, for a block message in Russian
  if (block) throw new Error(/газ|gas|fund/i.test(block) ? 'You need a little ETH on Arbitrum for the fee' : block)
  return { tx, an }
}

async function sendEvm(key: Uint8Array, account: number, tx: EvmTx, an: Awaited<ReturnType<typeof analyzeEvm>>, title: string, extra: Partial<JournalEntry> = {}) {
  const c = evmChain(tx.chainId)!
  const id = rid()
  let hash: `0x${string}`
  try {
    hash = await signAndSendEvm(key, tx, an)
  } catch (e) {
    if (e instanceof EvmSendUnknownError) await journal({ id, t: Date.now(), account, kind: 'send', chain: 'evm', network: c.name, title, status: 'sent', hash: e.hash, explorer: c.explorer ? `${c.explorer}/tx/${e.hash}` : undefined, error: 'The network reply was lost: check the explorer', ...extra })
    throw e
  }
  await journal({ id, t: Date.now(), account, kind: 'send', chain: 'evm', network: c.name, title, status: 'sent', hash, explorer: c.explorer ? `${c.explorer}/tx/${hash}` : undefined, assets: [{ symbol: 'USDC', chain: 'evm', chainId: tx.chainId }], ...extra })
  const st = await waitEvm(tx.chainId, hash)
  if (!extra.bridge) await journalSet(id, { status: st })
  if (st !== 'confirmed') throw new Error('The transaction failed')
  return id
}

/** Waits until Hyperliquid shows the deposit (up to 3 minutes; it says it credits in under one). */
async function credited(user: string, before: number, amount: number) {
  for (let i = 0; i < 18; i++) {
    await sleep(10_000)
    const a = await loadAccount(user).catch(() => null)
    if (a && a.accountValue >= before + amount * 0.95) return true
  }
  return false
}

/**
 * «Deposit»: one tap, one fingerprint. USDC on Arbitrum goes straight to the bridge; USDC elsewhere is brought to
 * this wallet's own Arbitrum address by LI.FI first (approval if needed, the swap or bridge), then what arrived goes
 * to the bridge. Everything is checked before the fingerprint; the status line follows it to the end.
 */
export async function startDeposit(s: Store, assets: Asset[], amountUi: string): Promise<void> {
  const user = perpsUser(s)
  if (!user) throw new Error('No EVM address')
  const refusal = perpsRefusal(s)
  if (refusal) throw new Error(refusal)
  if (job?.phase === 'run') throw new Error('A deposit is already in progress')
  const amount = Number(amountUi)
  const route = routeOf(assets, amount)
  if (route.kind === 'none') throw new Error(route.reason)
  const raw = parseUnits(amountUi, 6)
  const before = (await loadAccount(user).catch(() => null))?.accountValue ?? 0
  const prompt = `Deposit ${amountUi} USDC`

  if (route.kind === 'direct') {
    const { tx, an } = await bridgeTx(user, raw)
    await run(prompt, amountUi, async (k) => {
      setJob({ amount: amountUi, phase: 'run', text: 'Sending…' })
      await sendEvm(k.evm.key, k.account, tx, an, `Hyperliquid deposit · ${amountUi} USDC`, { to: HL_BRIDGE })
      setJob({ amount: amountUi, phase: 'run', text: 'Crediting…' })
      return credited(user, before, amount)
    })
    return
  }

  // from another network: everything checked before the fingerprint
  const from = route.from
  const fromToken: SwapToken = { chain: from.chain, chainId: from.chainId, id: from.token, symbol: 'USDC', decimals: 6 }
  if (from.chain === 'solana' && signRefusal(activeRow(s), 'solana')) throw new Error('This key does not sign on Solana')
  const input: PlanInput = { from: fromToken, to: ARB_USDC_TOKEN, amount: raw, evm: user, sol: s.sol, slippage: 0.005, apiKey: s.settings.lifiKey }
  // the bridge transfer at the end pays Arbitrum gas: a little ETH must be there
  const [eth, fees] = await Promise.all([client(ARB_CHAIN).getBalance({ address: user }), client(ARB_CHAIN).estimateFeesPerGas()])
  if (eth < 120_000n * (fees.maxFeePerGas ?? 0n)) throw new Error('You need a little ETH on Arbitrum for the fee')
  const rpc = solRpc(s.settings)
  const plan0 = from.chain === 'solana' ? await planSolSwap(input, rpc) : await planSwap(input)
  const block0 = blockOf(plan0.flags)
  if (block0) throw new Error(block0)
  if (plan0.quote.toAmountMin < parseUnits(String(MIN_DEPOSIT), 6)) throw new Error(`Less than ${MIN_DEPOSIT} USDC would arrive after the transfer`)

  await run(prompt, amountUi, async (k) => {
    const start = await arbUsdc(user)
    setJob({ amount: amountUi, phase: 'run', text: 'Moving to Arbitrum…' })
    let min: bigint
    if (from.chain === 'solana') {
      const p = plan0 as Awaited<ReturnType<typeof planSolSwap>>
      if (!p.message) throw new Error('No route found')
      const r = await sendSolSwap(rpc, p.message, (m) => solSign(m, k.sol.key), sendSolKnown)
      const id = rid()
      await journal({ id, t: Date.now(), account: k.account, kind: 'swap', chain: 'solana', network: 'Solana', title: p.journal.title, assets: p.journal.assets, status: 'sent', hash: r.signature, explorer: `https://solscan.io/tx/${r.signature}`, bridge: p.bridge })
      const c = await confirmSol(rpc, r.wire, r.signature, r.lastValidBlockHeight)
      if (c.status !== 'confirmed') {
        await journalSet(id, { status: c.status, error: c.error })
        throw new Error('The Solana transaction failed')
      }
      kickBridges()
      min = p.quote.toAmountMin
    } else {
      let p = plan0 as Awaited<ReturnType<typeof planSwap>>
      if (p.step === 'approve') {
        await sendEvm(k.evm.key, k.account, p.tx!, p.analysis!, p.journal.title)
        p = await planSwap(input)
        const b = blockOf(p.flags)
        if (b || p.step !== 'swap' || !p.tx || !p.analysis) throw new Error(b || 'No route found')
      }
      if (!p.tx || !p.analysis) throw new Error('No route found')
      await sendEvm(k.evm.key, k.account, p.tx, p.analysis, p.journal.title, { kind: 'swap', assets: p.journal.assets, bridge: p.bridge })
      kickBridges()
      min = p.quote.toAmountMin
    }
    // the bridge reports by itself; here only the money on Arbitrum matters (up to 30 minutes)
    setJob({ amount: amountUi, phase: 'run', text: 'On the way…' })
    let got = 0n
    for (let i = 0; i < 180; i++) {
      await sleep(10_000)
      got = (await arbUsdc(user).catch(() => start)) - start
      if (got >= (min * 999n) / 1000n) break
    }
    if (got < parseUnits(String(MIN_DEPOSIT), 6)) throw new Error('The USDC has not reached Arbitrum yet: check your history')
    setJob({ amount: amountUi, phase: 'run', text: 'Sending…' })
    const { tx, an } = await bridgeTx(user, got)
    const ui = formatUnits(got, 6)
    await sendEvm(k.evm.key, k.account, tx, an, `Hyperliquid deposit · ${ui} USDC`, { to: HL_BRIDGE })
    setJob({ amount: ui, phase: 'run', text: 'Crediting…' })
    return credited(user, before, Number(ui))
  })
}

/** The fingerprint, then `fn` with the keys; the status line says how it ended. */
async function run(prompt: string, amount: string, fn: (k: Keys) => Promise<boolean>) {
  setJob({ amount, phase: 'run', text: 'Confirm with your fingerprint' })
  try {
    const ok = await withKeys(prompt, fn)
    setJob({ amount, phase: 'done', text: ok ? 'Credited' : 'Will be credited in a couple of minutes' })
    sumRun = null
  } catch (e) {
    const m = String((e as Error)?.message || e)
    // a closed fingerprint prompt clears the job ("отмен": the cancel message of an Android set to Russian)
    if (/cancel|отмен|negative button|user_cancel/i.test(m)) setJob(null)
    else setJob({ amount, phase: 'fail', text: m.slice(0, 120) })
    throw e
  }
}
