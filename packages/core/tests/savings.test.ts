// "Savings": choosing the place, the transactions the wallet builds (Aave calldata, the exact approval, "All"),
// the checks of a simulation, and the protocols' Solana transactions (recorded for a throwaway signer).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { decodeFunctionData, erc20Abi, maxUint256 } from 'viem'
import { ed25519 } from '@noble/curves/ed25519.js'
import { b58, toB64 } from '../src/bytes'
import { AAVE_POOL_ABI, GATEWAY_ABI, WRAPPED_ABI, approveTx, checkAaveSimulation, depositNativeTx, rateToApy, reserveFlags, supplyTx, unwrapTx, withdrawTx } from '../src/savings/aave'
import { AAVE_MARKETS, aaveMarket, JITOSOL, JUP_LEND_PROGRAM, KAMINO_MAIN, KAMINO_PROGRAM, KAMINO_RESERVES, perDayOf, pickVenue, SAVINGS_COINS, savingsCoin, savingsCoinOf, USDC_SOL } from '../src/savings/catalog'
import { ALLOWED_PROGRAMS, DISC, acceptProtocolTx, checkSolSavings, instructionFlags, jupLendCall, kaminoCall, parseJitoApy } from '../src/savings/solana'
import type { EvmAnalysis } from '../src/evm/ops'
import type { SolAnalysis } from '../src/sol/analyze'
import { ATA_PROGRAM, compileMessage, decodeMessage, getAta, readU64, serializeTransaction, TOKEN_PROGRAM } from '../src/sol/tx'
import { WSOL } from '../src/sol/jupiter'

const ME = '0x1111111111111111111111111111111111111111' as const
const base = aaveMarket(8453)!
const USDC = base.stables[0]
const A_USDC = '0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB' as const
const A_WETH = '0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7' as const

describe('choosing the place', () => {
  it('the open place with the highest yield wins', () => {
    expect(pickVenue([{ venue: 'kamino', apy: 0.042, ok: true }, { venue: 'jupiter-lend', apy: 0.047, ok: true }])?.venue).toBe('jupiter-lend')
    expect(pickVenue([{ venue: 'kamino', apy: 0.052, ok: true }, { venue: 'jupiter-lend', apy: 0.047, ok: true }])?.venue).toBe('kamino')
  })
  it('a closed place never wins, whatever it pays', () => {
    expect(pickVenue([{ venue: 'kamino', apy: 0.2, ok: false }, { venue: 'jupiter-lend', apy: 0.01, ok: true }])?.venue).toBe('jupiter-lend')
    expect(pickVenue([{ venue: 'kamino', apy: 0.2, ok: false }])).toBeUndefined()
  })
  it('a place that does not say its yield loses to one that does; with none known the first open one', () => {
    expect(pickVenue([{ venue: 'kamino', ok: true }, { venue: 'jupiter-lend', apy: 0.001, ok: true }])?.venue).toBe('jupiter-lend')
    expect(pickVenue([{ venue: 'kamino', ok: true }, { venue: 'jupiter-lend', ok: true }])?.venue).toBe('kamino')
  })
  it('the catalogue: stablecoins and native coins of every Aave chain, Solana stablecoins in Kamino or Jupiter, SOL in JitoSOL', () => {
    expect(AAVE_MARKETS.map((m) => m.chainId).sort((a, b) => a - b)).toEqual([1, 10, 56, 100, 137, 8453, 42161, 43114])
    for (const m of AAVE_MARKETS) {
      expect(savingsCoin(`evm:${m.chainId}:native`)?.venues).toEqual(['aave'])
      expect(m.stables.length).toBeGreaterThan(0)
    }
    expect(savingsCoin('sol:USDC')?.venues).toEqual(['kamino', 'jupiter-lend'])
    expect(savingsCoin('sol:SOL')?.venues).toEqual(['jito'])
    expect(new Set(SAVINGS_COINS.map((c) => c.key)).size).toBe(SAVINGS_COINS.length)
    expect(KAMINO_RESERVES[USDC_SOL]).toBe('D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59')
  })
  it('a wallet coin finds its savings coin by network and address', () => {
    expect(savingsCoinOf({ chain: 'evm', chainId: 8453, id: USDC.address.toLowerCase() })?.key).toBe('evm:8453:USDC')
    expect(savingsCoinOf({ chain: 'evm', chainId: 56, id: 'native' })?.symbol).toBe('BNB')
    expect(savingsCoinOf({ chain: 'solana', id: 'SOL' })?.key).toBe('sol:SOL')
    expect(savingsCoinOf({ chain: 'solana', id: USDC_SOL })?.key).toBe('sol:USDC')
    expect(savingsCoinOf({ chain: 'evm', chainId: 8453, id: '0x0000000000000000000000000000000000000001' })).toBeUndefined()
    expect(savingsCoinOf({ chain: 'tron', id: 'TRX' })).toBeUndefined()
  })
  it('earnings a day', () => {
    expect(perDayOf([{ usd: 3650, apy: 0.1 }, { usd: 100 }])).toBeCloseTo(1, 6)
  })
})

describe('Aave transactions', () => {
  it('the approval is for the exact amount, to the Pool, never unlimited', () => {
    const t = approveTx(base, ME, USDC, 123_450_000n)
    expect(t.to).toBe(USDC.address)
    const d = decodeFunctionData({ abi: erc20Abi, data: t.data })
    expect(d.functionName).toBe('approve')
    expect(d.args).toEqual([base.pool, 123_450_000n])
    expect(t.value).toBe(0n)
  })
  it('supply(asset, amount, onBehalfOf = the wallet, referral 0)', () => {
    const t = supplyTx(base, ME, USDC, A_USDC, 5_000_000n)
    expect(t.to).toBe(base.pool)
    expect(t.data.slice(0, 10)).toBe('0x617ba037')
    const d = decodeFunctionData({ abi: AAVE_POOL_ABI, data: t.data })
    expect(d.functionName).toBe('supply')
    expect(d.args).toEqual([USDC.address, 5_000_000n, ME, 0])
    expect(t.expect).toEqual([{ token: USDC.address, symbol: 'USDC', decimals: 6, delta: -5_000_000n }, { token: A_USDC, symbol: 'aUSDC', decimals: 6, delta: 5_000_000n }])
  })
  it('"All" withdraws type(uint256).max to the wallet; a part withdraws exactly that', () => {
    const all = decodeFunctionData({ abi: AAVE_POOL_ABI, data: withdrawTx(base, ME, USDC, A_USDC, 'max', 7n).data })
    expect(all.functionName).toBe('withdraw')
    expect(all.args).toEqual([USDC.address, maxUint256, ME])
    const part = decodeFunctionData({ abi: AAVE_POOL_ABI, data: withdrawTx(base, ME, USDC, A_USDC, 2_500_000n, 2_500_000n).data })
    expect(part.args).toEqual([USDC.address, 2_500_000n, ME])
    expect(withdrawTx(base, ME, USDC, A_USDC, 'max', 7n).data.slice(0, 10)).toBe('0x69328dec')
  })
  it('a native coin goes in through the gateway with its value, and comes back unwrapped', () => {
    const t = depositNativeTx(base, ME, A_WETH, 10n ** 18n)
    expect(t.to).toBe(base.gateway)
    expect(t.value).toBe(10n ** 18n)
    const d = decodeFunctionData({ abi: GATEWAY_ABI, data: t.data })
    expect(d.functionName).toBe('depositETH')
    expect(d.args).toEqual([base.pool, ME, 0])
    const u = unwrapTx(base, ME, 42n)
    expect(u.to).toBe(base.wrapped.address)
    expect(decodeFunctionData({ abi: WRAPPED_ABI, data: u.data }).args).toEqual([42n])
  })
  it('yield and reserve state', () => {
    expect(rateToApy(0n)).toBe(0)
    expect(rateToApy(5n * 10n ** 25n)).toBeCloseTo(Math.exp(0.05) - 1, 4)
    expect(reserveFlags((1n << 56n) | (1n << 57n))).toEqual({ active: true, frozen: true, paused: false })
    expect(reserveFlags(1n << 60n)).toEqual({ active: false, frozen: false, paused: true })
  })
})

describe('Aave simulation must match', () => {
  const an = (changes: EvmAnalysis['changes']): EvmAnalysis => ({ changes, gas: 0n, feeWei: 0n, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, flags: [], approvals: [] })
  const ch = (token: any, delta: bigint) => ({ token, symbol: 'x', decimals: 6, delta })
  const p = { asset: USDC.address, aToken: A_USDC, wrapped: base.wrapped.address, amount: 1_000_000n }
  const blocked = (f: any[]) => f.some((x) => x.level === 'block')
  it('supply: the coin leaves exactly, the aToken comes (a few wei of rounding, or more by interest)', () => {
    expect(checkAaveSimulation('supply', an([ch(USDC.address, -1_000_000n), ch(A_USDC, 999_998n)]), p)).toEqual([])
    expect(checkAaveSimulation('supply', an([ch(USDC.address, -1_000_000n), ch(A_USDC, 1_000_090n)]), p)).toEqual([])
    expect(blocked(checkAaveSimulation('supply', an([ch(USDC.address, -1_000_001n), ch(A_USDC, 1_000_000n)]), p))).toBe(true)
    expect(blocked(checkAaveSimulation('supply', an([ch(USDC.address, -1_000_000n), ch(A_USDC, 900_000n)]), p))).toBe(true)
    expect(blocked(checkAaveSimulation('supply', an([ch(USDC.address, -1_000_000n), ch(A_USDC, 1_000_000n), ch('0x2222222222222222222222222222222222222222', -5n)]), p))).toBe(true)
    expect(blocked(checkAaveSimulation('supply', an([ch(USDC.address, -1_000_000n), ch(A_USDC, 1_000_000n), ch('native', -5n)]), p))).toBe(true)
  })
  it('approve moves nothing', () => {
    expect(checkAaveSimulation('approve', an([]), p)).toEqual([])
    expect(blocked(checkAaveSimulation('approve', an([ch(USDC.address, -1n)]), p))).toBe(true)
  })
  it('withdraw: the coin comes back by the amount; "All" by anything, never less than the aToken lost', () => {
    expect(checkAaveSimulation('withdraw', an([ch(A_USDC, -999_999n), ch(USDC.address, 1_000_000n)]), p)).toEqual([])
    expect(blocked(checkAaveSimulation('withdraw', an([ch(A_USDC, -1_000_000n), ch(USDC.address, 999_000n)]), p))).toBe(true)
    expect(checkAaveSimulation('withdraw', an([ch(A_USDC, -5_000_000n), ch(USDC.address, 5_000_000n)]), { ...p, max: true })).toEqual([])
    expect(blocked(checkAaveSimulation('withdraw', an([ch(A_USDC, -5_000_000n), ch(USDC.address, 4_000_000n)]), { ...p, max: true }))).toBe(true)
  })
  it('native deposit and unwrap', () => {
    const q = { ...p, asset: base.wrapped.address, aToken: A_WETH, amount: 10n ** 18n }
    expect(checkAaveSimulation('deposit-native', an([ch('native', -(10n ** 18n)), ch(A_WETH, 10n ** 18n + 12n)]), q)).toEqual([])
    expect(blocked(checkAaveSimulation('deposit-native', an([ch('native', -(2n * 10n ** 18n)), ch(A_WETH, 10n ** 18n)]), q))).toBe(true)
    expect(checkAaveSimulation('unwrap', an([ch('native', 10n ** 18n), ch(base.wrapped.address, -(10n ** 18n))]), q)).toEqual([])
  })
  it('a failed simulation is already blocked by the analysis', () => {
    expect(checkAaveSimulation('supply', { ...an([]), error: 'x' }, p)).toEqual([])
  })
})

describe('Solana: the protocols’ requests', () => {
  const owner = b58.encode(ed25519.getPublicKey(ed25519.utils.randomSecretKey()))
  const jl = { shares: 9_330_640n, convertToAssets: 1_071_738n, shareDecimals: 6 }
  it('Jupiter Lend: a deposit in base units; "All" redeems every share; a part withdraws the amount', () => {
    const d = jupLendCall({ op: 'deposit', coin: 'sol:USDC', venue: 'jupiter-lend', amount: '2.5' }, owner, USDC_SOL, 6, jl)
    expect(d.url).toMatch(/\/earn\/deposit$/)
    expect(d.json).toEqual({ asset: USDC_SOL, signer: owner, amount: '2500000' })
    expect(d.ix).toEqual({ program: JUP_LEND_PROGRAM, disc: [DISC.jupDeposit], amount: 2_500_000n })
    const all = jupLendCall({ op: 'withdraw', coin: 'sol:USDC', venue: 'jupiter-lend', amount: 'max' }, owner, USDC_SOL, 6, jl)
    expect(all.url).toMatch(/\/earn\/redeem$/)
    expect(all.json).toEqual({ asset: USDC_SOL, signer: owner, shares: '9330640' })
    expect(all.max).toBe(true)
    expect(all.amount).toBe((9_330_640n * 1_071_738n) / 1_000_000n)
    expect(all.ix.amount).toBe(9_330_640n)
    const part = jupLendCall({ op: 'withdraw', coin: 'sol:USDC', venue: 'jupiter-lend', amount: '1' }, owner, USDC_SOL, 6, jl)
    expect(part.url).toMatch(/\/earn\/withdraw$/)
    expect(part.json.amount).toBe('1000000')
  })
  it('Kamino: the amount in coin units; "All" is what the obligation holds', () => {
    const d = kaminoCall({ op: 'deposit', coin: 'sol:USDC', venue: 'kamino', amount: '2.5' }, owner, KAMINO_RESERVES[USDC_SOL], 6, 0n)
    expect(d.url).toMatch(/\/ktx\/klend\/deposit$/)
    expect(d.json).toEqual({ wallet: owner, market: KAMINO_MAIN, reserve: KAMINO_RESERVES[USDC_SOL], amount: '2.5' })
    expect(d.ix.amount).toBe(2_500_000n)
    const all = kaminoCall({ op: 'withdraw', coin: 'sol:USDC', venue: 'kamino', amount: 'max' }, owner, KAMINO_RESERVES[USDC_SOL], 6, 12_345_678n)
    expect(all.json.amount).toBe('12.345678')
    expect(all.max).toBe(true)
    expect(all.ix.amount).toBeUndefined()
  })
})

describe('Solana: recorded protocol transactions', () => {
  const rec = JSON.parse(readFileSync(new URL('./fixtures/savings-txs.json', import.meta.url), 'utf8'))
  const BH = '4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM'
  it('Kamino deposit: only Kamino and system programs, signed by the wallet alone, 2.5 USDC in its main instruction', () => {
    const msg = acceptProtocolTx(rec.kaminoDeposit, rec.signer, ALLOWED_PROGRAMS.kamino, BH)
    expect(decodeMessage(msg).recentBlockhash).toBe(BH)
    expect(instructionFlags(msg, { program: KAMINO_PROGRAM, disc: DISC.kaminoDeposit, amount: 2_500_000n })).toEqual([])
    expect(instructionFlags(msg, { program: KAMINO_PROGRAM, disc: DISC.kaminoDeposit, amount: 2_500_001n })[0].level).toBe('block')
  })
  it('Jupiter Lend deposit and redeem: the amount and the shares asked; the token account is added in front', () => {
    const jl = '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D'
    const msg = acceptProtocolTx(rec.jupDeposit, rec.signer, ALLOWED_PROGRAMS['jupiter-lend'], BH, { mint: jl, tokenProgram: TOKEN_PROGRAM })
    const m = decodeMessage(msg)
    expect(m.recentBlockhash).toBe(BH)
    expect(m.numRequiredSignatures).toBe(1)
    expect(m.accountKeys[0]).toBe(rec.signer)
    const first = m.instructions.find((i) => m.accountKeys[i.programIdIndex] !== 'ComputeBudget111111111111111111111111111111')!
    expect(m.accountKeys[first.programIdIndex]).toBe(ATA_PROGRAM)
    expect(m.accountKeys[first.accounts[1]]).toBe(getAta(rec.signer, jl, TOKEN_PROGRAM))
    expect(Array.from(first.data)).toEqual([1])
    expect(instructionFlags(msg, { program: JUP_LEND_PROGRAM, disc: [DISC.jupDeposit], amount: 2_500_000n })).toEqual([])
    const red = acceptProtocolTx(rec.jupRedeem, rec.signer, ALLOWED_PROGRAMS['jupiter-lend'], BH)
    expect(instructionFlags(red, { program: JUP_LEND_PROGRAM, disc: [DISC.jupRedeem], amount: 777_777n })).toEqual([])
    expect(instructionFlags(red, { program: JUP_LEND_PROGRAM, disc: [DISC.jupDeposit], amount: 777_777n })[0].level).toBe('block')
    const main = decodeMessage(red).instructions.find((i) => decodeMessage(red).accountKeys[i.programIdIndex] === JUP_LEND_PROGRAM)!
    expect(readU64(main.data, 8)).toBe(777_777n)
  })
  it('refused: another signer, or a program that is not the protocol’s', () => {
    expect(() => acceptProtocolTx(rec.kaminoDeposit, b58.encode(new Uint8Array(32).fill(7)), ALLOWED_PROGRAMS.kamino, BH)).toThrow(/Only this wallet may sign/)
    expect(() => acceptProtocolTx(rec.kaminoDeposit, rec.signer, ALLOWED_PROGRAMS['jupiter-lend'], BH)).toThrow(/unknown program/)
    const foreign = b58.encode(new Uint8Array(32).fill(9))
    const msg = compileMessage(rec.signer, [{ programId: foreign, keys: [{ pubkey: rec.signer, isSigner: true, isWritable: true }], data: new Uint8Array([1]) }], BH)
    expect(() => acceptProtocolTx(toB64(serializeTransaction([new Uint8Array(64)], msg)), rec.signer, ALLOWED_PROGRAMS.kamino, BH)).toThrow(/unknown program/)
  })
})

describe('Solana simulation must match', () => {
  const sa = (solDelta: bigint, tokens: [string, bigint][]): SolAnalysis => ({ solDelta, fee: 5000n, tokens: tokens.map(([mint, delta]) => ({ mint, delta, decimals: 6, program: TOKEN_PROGRAM })), programs: [], flags: [], units: 0, logs: [] })
  const JL = '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D'
  const blocked = (f: any[]) => f.some((x) => x.level === 'block')
  it('deposit: the coin leaves by the amount (Kamino may take a unit less), never more; rent within limits', () => {
    expect(checkSolSavings('deposit', sa(-30_000_000n, [[USDC_SOL, -3_250_000n]]), { mint: USDC_SOL, amount: 3_250_000n })).toEqual([])
    expect(checkSolSavings('deposit', sa(0n, [[USDC_SOL, -3_249_999n]]), { mint: USDC_SOL, amount: 3_250_000n })).toEqual([])
    expect(blocked(checkSolSavings('deposit', sa(0n, [[USDC_SOL, -3_250_001n]]), { mint: USDC_SOL, amount: 3_250_000n }))).toBe(true)
    expect(blocked(checkSolSavings('deposit', sa(-200_000_000n, [[USDC_SOL, -3_250_000n]]), { mint: USDC_SOL, amount: 3_250_000n }))).toBe(true)
    expect(blocked(checkSolSavings('deposit', sa(0n, [[USDC_SOL, -3_250_000n], [JITOSOL, -1n]]), { mint: USDC_SOL, amount: 3_250_000n }))).toBe(true)
    expect(checkSolSavings('deposit', sa(-1_500_000n, [[USDC_SOL, -3_250_000n], [JL, 3_032_452n]]), { mint: USDC_SOL, receipt: JL, amount: 3_250_000n })).toEqual([])
    expect(blocked(checkSolSavings('deposit', sa(0n, [[USDC_SOL, -3_250_000n]]), { mint: USDC_SOL, receipt: JL, amount: 3_250_000n }))).toBe(true)
  })
  it('withdraw: the coin comes back; "All" any amount; the receipt must leave', () => {
    expect(checkSolSavings('withdraw', sa(0n, [[USDC_SOL, 1_500_000n], [JL, -1_399_000n]]), { mint: USDC_SOL, receipt: JL, amount: 1_500_000n })).toEqual([])
    expect(blocked(checkSolSavings('withdraw', sa(0n, [[USDC_SOL, 1_400_000n], [JL, -1_399_000n]]), { mint: USDC_SOL, receipt: JL, amount: 1_500_000n }))).toBe(true)
    expect(checkSolSavings('withdraw', sa(0n, [[USDC_SOL, 9_000_001n], [JL, -8_400_000n]]), { mint: USDC_SOL, receipt: JL, amount: 9_000_000n, max: true })).toEqual([])
    expect(blocked(checkSolSavings('withdraw', sa(0n, [[USDC_SOL, 1_500_000n]]), { mint: USDC_SOL, receipt: JL, amount: 1_500_000n }))).toBe(true)
  })
  it('JitoSOL swaps: wrapped SOL counts as SOL; at least the promised amount comes', () => {
    const p = { mint: WSOL, receipt: JITOSOL, amount: 50_000_000n, minOut: 38_000_000n }
    expect(checkSolSavings('swap-in', sa(-50_000_000n, [[JITOSOL, 38_067_537n]]), p)).toEqual([])
    expect(checkSolSavings('swap-in', sa(231_430_525n, [[JITOSOL, 38_067_537n], [WSOL, -281_430_525n]]), p)).toEqual([])
    expect(blocked(checkSolSavings('swap-in', sa(-50_000_000n, [[JITOSOL, 37_000_000n]]), p))).toBe(true)
    expect(blocked(checkSolSavings('swap-in', sa(-90_000_000n, [[JITOSOL, 38_067_537n]]), p))).toBe(true)
    const q = { mint: JITOSOL, amount: 10_000_000n, minOut: 12_000_000n }
    expect(checkSolSavings('swap-out', sa(12_100_000n, [[JITOSOL, -10_000_000n]]), q)).toEqual([])
    expect(blocked(checkSolSavings('swap-out', sa(12_100_000n, [[JITOSOL, -10_000_001n]]), q))).toBe(true)
  })
  it('Jito yield: the last point of its stats', () => {
    expect(parseJitoApy({ apy: [{ data: 0.05 }, { data: 0.0467 }] })).toBe(0.0467)
    expect(parseJitoApy({ apy: [] })).toBeUndefined()
    expect(parseJitoApy({ apy: [{ data: 3 }] })).toBeUndefined()
  })
})
