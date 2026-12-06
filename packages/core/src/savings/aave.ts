// Savings on EVM chains: Aave v3 Pool supply. A stablecoin goes in with an exact approval and supply(); the native coin
// goes in through Aave's WrappedTokenGateway (depositETH, no approval). The way back is Pool.withdraw() of the coin,
// the whole balance with type(uint256).max; the native coin comes back as its wrapped token and one more transaction
// unwraps it. Each step is built here, simulated before the preview and compared with what was built.
// Addresses and their sources: catalog.ts.
import { encodeFunctionData, erc20Abi, maxUint256, parseAbi } from 'viem'
import { analyzeEvm, client, type EvmAnalysis, type EvmChange, type EvmTx } from '../evm/ops'
import type { Flag } from '../sol/analyze'
import { formatUnits, parseUnits } from '../sol/tx'
import { aaveMarket, type AaveAsset, type AaveMarket, type SavingsCoin, type SavingsRequest, type SavingsRow } from './catalog'
import type { SavingsPlan } from './plan'

export const AAVE_POOL_ABI = parseAbi([
  'function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)',
  'function withdraw(address asset, uint256 amount, address to) returns (uint256)',
  'function ADDRESSES_PROVIDER() view returns (address)',
  'function getReserveData(address) view returns ((uint256 configuration, uint128 liquidityIndex, uint128 currentLiquidityRate, uint128 variableBorrowIndex, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, uint16 id, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint128 accruedToTreasury, uint128 unbacked, uint128 isolationModeTotalDebt))'
])
export const GATEWAY_ABI = parseAbi(['function depositETH(address pool, address onBehalfOf, uint16 referralCode) payable', 'function getWETHAddress() view returns (address)'])
export const WRAPPED_ABI = parseAbi(['function withdraw(uint256 wad)', 'function deposit() payable'])
const PROVIDER_ABI = parseAbi(['function getPriceOracle() view returns (address)'])
const ORACLE_ABI = parseAbi(['function getAssetsPrices(address[]) view returns (uint256[])', 'function BASE_CURRENCY_UNIT() view returns (uint256)'])

/* ---------------- reserves ---------------- */
export interface AaveReserve {
  asset: `0x${string}`
  aToken: `0x${string}`
  /** supply APY, a fraction */
  apy: number
  active: boolean
  frozen: boolean
  paused: boolean
}
const RAY = 1e27
const YEAR = 31_536_000
/** Aave's currentLiquidityRate (a yearly rate in ray, compounded every second) as a yearly yield. */
export const rateToApy = (rate: bigint) => Math.pow(1 + Number(rate) / RAY / YEAR, YEAR) - 1
/** ReserveConfigurationMap: bit 56 active, 57 frozen, 60 paused. */
export function reserveFlags(configuration: bigint) {
  const bit = (n: number) => ((configuration >> BigInt(n)) & 1n) === 1n
  return { active: bit(56), frozen: bit(57), paused: bit(60) }
}
export function reserveOf(asset: `0x${string}`, d: { configuration: bigint; currentLiquidityRate: bigint; aTokenAddress: `0x${string}` }): AaveReserve | undefined {
  if (!d || /^0x0{40}$/i.test(d.aTokenAddress)) return undefined
  return { asset, aToken: d.aTokenAddress, apy: rateToApy(d.currentLiquidityRate), ...reserveFlags(d.configuration) }
}

const assetsOf = (m: AaveMarket): AaveAsset[] => [...m.stables, m.wrapped]
const reserveCache = new Map<number, { at: number; v: Map<string, AaveReserve> }>()
/** The market's reserves for the coins savings use, by asset address (lower case); kept for 5 minutes. */
export async function aaveReserves(m: AaveMarket, fresh = false): Promise<Map<string, AaveReserve>> {
  const hit = reserveCache.get(m.chainId)
  if (hit && !fresh && Date.now() - hit.at < 5 * 60_000) return hit.v
  const list = assetsOf(m)
  const c = client(m.chainId)
  const res = await Promise.all(list.map((a) => c.readContract({ address: m.pool, abi: AAVE_POOL_ABI, functionName: 'getReserveData', args: [a.address] }).then((d) => reserveOf(a.address, d as any), () => undefined)))
  const v = new Map<string, AaveReserve>()
  res.forEach((r, i) => r && v.set(list[i].address.toLowerCase(), r))
  if (!v.size) throw new Error(`Aave on ${m.network} did not respond`)
  reserveCache.set(m.chainId, { at: Date.now(), v })
  return v
}

/** The wallet's savings in one market: the aToken balances of the coins savings use, priced by Aave's own oracle. */
export async function aaveRows(m: AaveMarket, owner: `0x${string}`): Promise<SavingsRow[]> {
  const reserves = await aaveReserves(m)
  const c = client(m.chainId)
  const list = assetsOf(m).filter((a) => reserves.has(a.address.toLowerCase()))
  const bals = await Promise.all(list.map((a) => c.readContract({ address: reserves.get(a.address.toLowerCase())!.aToken, abi: erc20Abi, functionName: 'balanceOf', args: [owner] }).then((v) => v as bigint)))
  const held = list.map((a, i) => ({ a, bal: bals[i] })).filter((x) => x.bal > 0n)
  if (!held.length) return []
  let prices: number[] = held.map(() => 0)
  try {
    const provider = await c.readContract({ address: m.pool, abi: AAVE_POOL_ABI, functionName: 'ADDRESSES_PROVIDER' })
    const oracle = await c.readContract({ address: provider, abi: PROVIDER_ABI, functionName: 'getPriceOracle' })
    const [raw, unit] = await Promise.all([c.readContract({ address: oracle, abi: ORACLE_ABI, functionName: 'getAssetsPrices', args: [held.map((x) => x.a.address)] }), c.readContract({ address: oracle, abi: ORACLE_ABI, functionName: 'BASE_CURRENCY_UNIT' }).catch(() => 100000000n)])
    prices = raw.map((p) => Number(p) / Number(unit))
  } catch {
    /* no prices: the rows are still shown, worth $0 */
  }
  return held.map(({ a, bal }, i) => {
    const native = a.address.toLowerCase() === m.wrapped.address.toLowerCase()
    const symbol = native ? m.native : a.symbol
    const coin = `evm:${m.chainId}:${native ? 'native' : a.symbol}`
    const amount = formatUnits(bal, a.decimals)
    return { id: coin + '|aave', coin, venue: 'aave' as const, family: 'evm' as const, chainId: m.chainId, network: m.network, symbol, amount, usd: Number(amount) * prices[i], apy: reserves.get(a.address.toLowerCase())!.apy, unit: { symbol, decimals: a.decimals, max: amount } }
  })
}

/* ---------------- transactions (pure) ---------------- */
const change = (token: `0x${string}` | 'native', symbol: string, decimals: number, delta: bigint): EvmChange => ({ token, symbol, decimals, delta })
export function approveTx(m: AaveMarket, from: `0x${string}`, a: AaveAsset, amount: bigint): EvmTx {
  return { chainId: m.chainId, from, to: a.address, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [m.pool, amount] }), expect: [] }
}
export function supplyTx(m: AaveMarket, from: `0x${string}`, a: AaveAsset, aToken: `0x${string}`, amount: bigint): EvmTx {
  return { chainId: m.chainId, from, to: m.pool, value: 0n, data: encodeFunctionData({ abi: AAVE_POOL_ABI, functionName: 'supply', args: [a.address, amount, from, 0] }), expect: [change(a.address, a.symbol, a.decimals, -amount), change(aToken, 'a' + a.symbol, a.decimals, amount)] }
}
export function depositNativeTx(m: AaveMarket, from: `0x${string}`, aToken: `0x${string}`, amount: bigint): EvmTx {
  return { chainId: m.chainId, from, to: m.gateway, value: amount, data: encodeFunctionData({ abi: GATEWAY_ABI, functionName: 'depositETH', args: [m.pool, from, 0] }), expect: [change('native', m.native, 18, -amount), change(aToken, 'a' + m.wrapped.symbol, 18, amount)] }
}
/** `amount` 'max' withdraws the whole balance (type(uint256).max); `expectAmount` is what the wallet expects back. */
export function withdrawTx(m: AaveMarket, from: `0x${string}`, a: AaveAsset, aToken: `0x${string}`, amount: bigint | 'max', expectAmount: bigint): EvmTx {
  return { chainId: m.chainId, from, to: m.pool, value: 0n, data: encodeFunctionData({ abi: AAVE_POOL_ABI, functionName: 'withdraw', args: [a.address, amount === 'max' ? maxUint256 : amount, from] }), expect: [change(aToken, 'a' + a.symbol, a.decimals, -expectAmount), change(a.address, a.symbol, a.decimals, expectAmount)] }
}
export function unwrapTx(m: AaveMarket, from: `0x${string}`, amount: bigint): EvmTx {
  return { chainId: m.chainId, from, to: m.wrapped.address, value: 0n, data: encodeFunctionData({ abi: WRAPPED_ABI, functionName: 'withdraw', args: [amount] }), expect: [change(m.wrapped.address, m.wrapped.symbol, 18, -amount), change('native', m.native, 18, amount)] }
}

/* ---------------- the simulation must show what was built ---------------- */
export type AaveStep = 'approve' | 'supply' | 'deposit-native' | 'withdraw' | 'unwrap'
/**
 * aTokens round by a few wei (scaled balances), and the simulated block is a little later than the last one, so an
 * aToken balance the wallet already had grows by its interest in between: the aToken may only differ from the amount
 * in the wallet's favour, beyond this rounding.
 */
const tolOf = (want: bigint) => 3n + want / 1_000_000_000n
const atLeast = (x: bigint, want: bigint) => x >= want - tolOf(want)
/**
 * Nothing but the coins of this step may move, and by the amounts built: the coin exactly, the aToken never to the
 * wallet's loss. For a whole-balance withdrawal (`max`) any amount of the coin may come back, never less than the aToken lost. Anything else blocks the step.
 */
export function checkAaveSimulation(step: AaveStep, a: EvmAnalysis, p: { asset?: `0x${string}`; aToken?: `0x${string}`; wrapped?: `0x${string}`; amount: bigint; max?: boolean }): Flag[] {
  if (a.error) return []
  const bad = (what: string): Flag[] => [{ level: 'block', code: 'savings-sim', message: `The simulation does not match what the wallet built: ${what}. Signing canceled` }]
  const is = (c: EvmChange, t?: string) => !!t && c.token !== 'native' && c.token.toLowerCase() === t.toLowerCase()
  const sum = (f: (c: EvmChange) => boolean) => a.changes.filter(f).reduce((n, c) => n + c.delta, 0n)
  const native = sum((c) => c.token === 'native')
  const asset = sum((c) => is(c, p.asset))
  const aTok = sum((c) => is(c, p.aToken))
  const wrapped = sum((c) => is(c, p.wrapped))
  const others = a.changes.filter((c) => c.token !== 'native' && !is(c, p.asset) && !is(c, p.aToken) && !is(c, p.wrapped))
  if (others.length) return bad(`other tokens change (${others.map((c) => c.symbol).join(', ')})`)
  if (step === 'approve') return native === 0n && asset === 0n && aTok === 0n ? [] : bad('the approval moves funds')
  if (step === 'supply') return native === 0n && asset === -p.amount && atLeast(aTok, p.amount) ? [] : bad('the amounts do not match the deposit')
  if (step === 'deposit-native') return native === -p.amount && asset === 0n && atLeast(aTok, p.amount) ? [] : bad('the amounts do not match the deposit')
  if (step === 'withdraw') {
    if (native !== 0n || asset <= 0n) return bad('the coins do not come back')
    if (-aTok > asset + tolOf(asset)) return bad('Aave takes more than it returns')
    return p.max || asset === p.amount ? [] : bad('the wrong amount comes back')
  }
  return native === p.amount && wrapped === -p.amount ? [] : bad('the amounts do not match the withdrawal')
}

/* ---------------- one step, ready for the preview ---------------- */
const ui = (raw: bigint, d: number) => {
  const s = formatUnits(raw, d)
  return s.includes('.') ? s.replace(/(\.\d{0,6})\d*$/, '$1').replace(/0+$/, '').replace(/\.$/, '') : s
}
const ZERO = 0n
const USDT_RESET = (m: AaveMarket, a: AaveAsset) => m.chainId === 1 && a.symbol === 'USDT'
/** Gas kept back when "Max" of a native coin goes in (depositETH takes about 250 000), and a floor per chain for L1 data fees. */
const NATIVE_GAS = 800_000n
const NATIVE_FLOOR: Record<number, bigint> = { 1: 0n, 8453: 5n * 10n ** 13n, 10: 5n * 10n ** 13n, 42161: 5n * 10n ** 13n, 56: 5n * 10n ** 14n, 137: 10n ** 17n, 43114: 10n ** 16n, 100: 10n ** 16n }

/** What "Max" of a native coin may put in: the balance minus a reserve for this and the later transactions. */
export async function aaveNativeMax(chainId: number, balance: bigint): Promise<bigint> {
  const fees = await client(chainId).estimateFeesPerGas().catch(() => ({ maxFeePerGas: 100n * 10n ** 9n }))
  const reserve = (fees.maxFeePerGas ?? 100n * 10n ** 9n) * NATIVE_GAS
  const keep = reserve > (NATIVE_FLOOR[chainId] ?? 0n) ? reserve : NATIVE_FLOOR[chainId] ?? 0n
  return balance > keep ? balance - keep : 0n
}

export async function aavePlan(req: SavingsRequest, coin: SavingsCoin, owner: `0x${string}`, now = Date.now()): Promise<SavingsPlan> {
  const m = aaveMarket(coin.chainId!)
  if (!m) throw new Error('Savings are not available on this network')
  const native = coin.asset === 'native'
  const asset: AaveAsset = native ? m.wrapped : m.stables.find((t) => t.address.toLowerCase() === coin.asset.toLowerCase())!
  if (!asset) throw new Error('Aave does not accept this coin')
  const reserves = await aaveReserves(m, true)
  const r = reserves.get(asset.address.toLowerCase())
  if (!r) throw new Error(`Aave has no ${asset.symbol} market`)
  if (!r.active || r.paused) throw new Error('Aave has paused this market')
  const c = client(m.chainId)
  const base = { req, network: m.network, family: 'evm' as const, chainId: m.chainId, symbol: coin.symbol, expiresAt: now + 90_000, venue: 'aave' as const }
  const finish = (t: EvmTx, an: EvmAnalysis, step: AaveStep, amount: bigint, x: { title: string; journalTitle: string; details: SavingsPlan['details']; max?: boolean; next?: SavingsRequest; step?: SavingsPlan['step'] }): SavingsPlan => {
    const flags = [...an.flags, ...checkAaveSimulation(step, an, { asset: asset.address, aToken: r.aToken, wrapped: m.wrapped.address, amount, max: x.max })]
    const blocked = flags.some((f) => f.level === 'block')
    const changes = an.changes.map((ch) => ({ symbol: ch.token !== 'native' && ch.token.toLowerCase() === r.aToken.toLowerCase() ? `${asset.symbol} in Aave` : ch.symbol, amount: (ch.delta > 0n ? '+' : '') + formatUnits(ch.delta, ch.decimals) }))
    return { ...base, title: x.title, journalTitle: x.journalTitle, details: x.details, flags, changes, fee: `up to ${ui(an.feeWei, 18)} ${m.native}`, sign: blocked ? undefined : { family: 'evm', tx: t, analysis: an }, next: blocked ? undefined : x.next, step: x.step }
  }
  const where = { label: 'To', value: `Aave v3, ${m.network} (${m.pool})` }

  if (req.op === 'deposit') {
    if (r.frozen) throw new Error('Aave is not accepting new deposits to this market right now')
    const amount = parseUnits(req.amount, coin.decimals)
    if (amount <= ZERO) throw new Error('The amount must be greater than zero')
    const apy = { label: 'Yield', value: `≈ ${(r.apy * 100).toFixed(2)}% a year` }
    if (native) {
      const t = depositNativeTx(m, owner, r.aToken, amount)
      const an = await analyzeEvm(t)
      return finish(t, an, 'deposit-native', amount, { title: 'To savings', journalTitle: `${ui(amount, 18)} ${m.native} to savings (Aave)`, details: [where, apy, { label: 'Via', value: `WrappedTokenGateway ${m.gateway}` }] })
    }
    const allowance = (await c.readContract({ address: asset.address, abi: erc20Abi, functionName: 'allowance', args: [owner, m.pool] })) as bigint
    if (allowance < amount) {
      // USDT on Ethereum refuses to change a non-zero allowance: it is set to zero first
      const reset = allowance > ZERO && USDT_RESET(m, asset)
      const t = approveTx(m, owner, asset, reset ? ZERO : amount)
      const an = await analyzeEvm(t)
      return finish(t, an, 'approve', amount, {
        title: reset ? 'Reset approval' : 'Approval for Aave',
        journalTitle: reset ? `Reset ${asset.symbol} approval for Aave` : `Approval for ${ui(amount, asset.decimals)} ${asset.symbol} for Aave`,
        details: [{ label: 'Approved spender', value: `Aave Pool ${m.pool}` }, { label: 'Amount', value: reset ? '0' : `${ui(amount, asset.decimals)} ${asset.symbol}, exactly for this deposit` }],
        next: req,
        step: { n: 1, of: reset ? 3 : 2 }
      })
    }
    const t = supplyTx(m, owner, asset, r.aToken, amount)
    const an = await analyzeEvm(t)
    return finish(t, an, 'supply', amount, { title: 'To savings', journalTitle: `${ui(amount, asset.decimals)} ${asset.symbol} to savings (Aave)`, details: [where, apy] })
  }

  if (req.op === 'withdraw') {
    const bal = (await c.readContract({ address: r.aToken, abi: erc20Abi, functionName: 'balanceOf', args: [owner] })) as bigint
    if (bal <= ZERO) throw new Error('You have none of this coin in Aave')
    const max = req.amount === 'max'
    const amount = max ? bal : parseUnits(req.amount, asset.decimals)
    if (amount <= ZERO) throw new Error('The amount must be greater than zero')
    if (amount > bal) throw new Error(`You have ${ui(bal, asset.decimals)} ${asset.symbol} in Aave: less than the amount`)
    const t = withdrawTx(m, owner, asset, r.aToken, max ? 'max' : amount, amount)
    const an = await analyzeEvm(t)
    const next: SavingsRequest | undefined = native ? { op: 'unwrap', coin: coin.key, venue: 'aave', amount: formatUnits(amount, 18) } : undefined
    return finish(t, an, 'withdraw', amount, {
      title: 'Withdraw from savings',
      journalTitle: `${ui(amount, asset.decimals)} ${coin.symbol} from savings (Aave)`,
      details: [{ label: 'From', value: `Aave v3, ${m.network}` }, { label: 'Amount', value: max ? 'all' : `${ui(amount, asset.decimals)} ${coin.symbol}` }],
      max,
      next,
      step: native ? { n: 1, of: 2 } : undefined
    })
  }

  if (req.op === 'unwrap') {
    if (!native) throw new Error('Nothing to unwrap')
    const held = (await c.readContract({ address: m.wrapped.address, abi: erc20Abi, functionName: 'balanceOf', args: [owner] })) as bigint
    const want = parseUnits(req.amount, 18)
    // a whole-balance withdrawal brings back a few wei more than was read before it: what came back, never more than is held
    const amount = want < held ? want : held
    if (amount <= ZERO) throw new Error(`The wallet has no ${m.wrapped.symbol}`)
    const t = unwrapTx(m, owner, amount)
    const an = await analyzeEvm(t)
    return finish(t, an, 'unwrap', amount, { title: `${m.wrapped.symbol} to ${m.native}`, journalTitle: `${ui(amount, 18)} ${m.wrapped.symbol} to ${m.native}`, details: [{ label: 'Contract', value: m.wrapped.address }], step: { n: 2, of: 2 } })
  }
  throw new Error('Unknown operation')
}
