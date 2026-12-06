// Hyperliquid (core/hyperliquid): msgpack, the action hash and both EIP-712 schemes against the official Python SDK's
// published vectors (hyperliquid-python-sdk tests/signing_test.py, same key, actions and expected r/s/v); the order
// wire format and rounding; the liquidation estimate; the deposit route; and parsing of recorded /info answers
// (tests/vectors/hyperliquid, recorded read-only from api.hyperliquid.xyz for a dummy address). No network.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { getAddress, hexToBytes, toHex } from 'viem'
import {
  actionHash,
  closeAction,
  depositRoute,
  floatToWire,
  floorSz,
  HL_BRIDGE,
  liqPrice,
  matches,
  mergeCandle,
  orderAction,
  orderWire,
  packb,
  parseAccount,
  parseAgents,
  parseAssetData,
  parseCandles,
  parseFees,
  parseFills,
  parseMarkets,
  parseOrders,
  planOrder,
  positionTpslAction,
  roundPx,
  signL1Action,
  signUserAction,
  slippagePx,
  validPx,
  type Market,
  type PlanAccount
} from '../src/hyperliquid'

const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'vectors/hyperliquid')
const rec = (f: string) => JSON.parse(readFileSync(resolve(dir, f), 'utf8'))
const KEY = hexToBytes('0x0123456789012345678901234567890123456789012345678901234567890123')
// the SDK prints r and s with to_hex(int): leading zeros dropped, so they are compared as numbers
const same = (sig: { r: string; s: string; v: number }, r: string, s: string, v: number) => {
  expect(BigInt(sig.r)).toBe(BigInt(r))
  expect(BigInt(sig.s)).toBe(BigInt(s))
  expect(sig.v).toBe(v)
}
const hx = (b: Uint8Array) => toHex(b).slice(2)

describe('msgpack', () => {
  it('packs as msgpack-python does', () => {
    expect(hx(packb({ a: 1 }))).toBe('81a16101')
    expect(hx(packb(-1))).toBe('ff')
    expect(hx(packb(-33))).toBe('d0df')
    expect(hx(packb(128))).toBe('cc80')
    expect(hx(packb(65536))).toBe('ce00010000')
    expect(hx(packb(100000000000))).toBe('cf000000174876e800')
    expect(hx(packb(12312312312300000000n))).toBe('cf' + (12312312312300000000n).toString(16).padStart(16, '0'))
    expect(hx(packb(null))).toBe('c0')
    expect(hx(packb([true, false]))).toBe('92c3c2')
    expect(hx(packb('x'.repeat(32)))).toBe('d920' + '78'.repeat(32))
    expect(hx(packb(new Uint8Array([1, 2])))).toBe('c4020102')
    expect(hx(packb(1.5))).toBe('cb3ff8000000000000')
    // optional fields that are undefined are left out, as a Python dict without the key
    expect(hx(packb({ a: 1, c: undefined }))).toBe('81a16101')
  })
})

describe('signing: SDK vectors (signing_test.py)', () => {
  it('phantom agent of a production order (test_phantom_agent_creation_matches_production)', () => {
    const action = orderAction([orderWire({ asset: 4, isBuy: true, px: 1670.1, sz: 0.0147, reduceOnly: false, type: { limit: { tif: 'Ioc' } } })])
    expect(actionHash(action, 1677777606040)).toBe('0x0fcbeda5ae3c4950a548021552a4fea2226858c4453571bf3f24ba017eac2908')
  })
  it('L1 action (test_l1_action_signing_matches)', async () => {
    const action = { type: 'dummy', num: 100000000000 }
    same(await signL1Action(KEY, action, 0, true), '0x53749d5b30552aeb2fca34b530185976545bb22d0b3ce6f62e31be961a59298', '0x755c40ba9bf05223521753995abb2f73ab3229be8ec921f350cb447e384d8ed8', 27)
    same(await signL1Action(KEY, action, 0, false), '0x542af61ef1f429707e3c76c5293c80d01f74ef853e34b76efffcb57e574f9510', '0x17b8b32f086e8cdede991f1e2c529f5dd5297cbe8128500e00cbaf766204a613', 28)
  })
  it('order (test_l1_action_signing_order_matches)', async () => {
    const action = orderAction([orderWire({ asset: 1, isBuy: true, px: 100, sz: 100, reduceOnly: false, type: { limit: { tif: 'Gtc' } } })])
    same(await signL1Action(KEY, action, 0, true), '0xd65369825a9df5d80099e513cce430311d7d26ddf477f5b3a33d2806b100d78e', '0x2b54116ff64054968aa237c20ca9ff68000f977c93289157748a3162b6ea940e', 28)
    same(await signL1Action(KEY, action, 0, false), '0x82b2ba28e76b3d761093aaded1b1cdad4960b3af30212b343fb2e6cdfa4e3d54', '0x6b53878fc99d26047f4d7e8c90eb98955a109f44209163f52d8dc4278cbbd9f5', 27)
  })
  it('order with cloid (test_l1_action_signing_order_with_cloid_matches)', async () => {
    const action = orderAction([orderWire({ asset: 1, isBuy: true, px: 100, sz: 100, reduceOnly: false, type: { limit: { tif: 'Gtc' } }, cloid: '0x00000000000000000000000000000001' })])
    same(await signL1Action(KEY, action, 0, true), '0x41ae18e8239a56cacbc5dad94d45d0b747e5da11ad564077fcac71277a946e3', '0x3c61f667e747404fe7eea8f90ab0e76cc12ce60270438b2058324681a00116da', 27)
    same(await signL1Action(KEY, action, 0, false), '0xeba0664bed2676fc4e5a743bf89e5c7501aa6d870bdb9446e122c9466c5cd16d', '0x7f3e74825c9114bc59086f1eebea2928c190fdfbfde144827cb02b85bbe90988', 28)
  })
  it('with a vault (test_l1_action_signing_matches_with_vault)', async () => {
    const action = { type: 'dummy', num: 100000000000 }
    const vault = '0x1719884eb866cb12b2287399b15f7db5e7d775ea'
    same(await signL1Action(KEY, action, 0, true, vault), '0x3c548db75e479f8012acf3000ca3a6b05606bc2ec0c29c50c515066a326239', '0x4d402be7396ce74fbba3795769cda45aec00dc3125a984f2a9f23177b190da2c', 28)
    same(await signL1Action(KEY, action, 0, false, vault), '0xe281d2fb5c6e25ca01601f878e4d69c965bb598b88fac58e475dd1f5e56c362b', '0x7ddad27e9a238d045c035bc606349d075d5c5cd00a6cd1da23ab5c39d4ef0f60', 27)
  })
  it('TP/SL trigger order (test_l1_action_signing_tpsl_order_matches)', async () => {
    const action = orderAction([orderWire({ asset: 1, isBuy: true, px: 100, sz: 100, reduceOnly: false, type: { trigger: { triggerPx: 103, isMarket: true, tpsl: 'sl' } } })])
    same(await signL1Action(KEY, action, 0, true), '0x98343f2b5ae8e26bb2587daad3863bc70d8792b09af1841b6fdd530a2065a3f9', '0x6b5bb6bb0633b710aa22b721dd9dee6d083646a5f8e581a20b545be6c1feb405', 27)
    same(await signL1Action(KEY, action, 0, false), '0x971c554d917c44e0e1b6cc45d8f9404f32172a9d3b3566262347d0302896a2e4', '0x206257b104788f80450f8e786c329daa589aa0b32ba96948201ae556d5637eac', 28)
  })
  it('createSubAccount, subAccountTransfer and scheduleCancel (msgpack of strings, bools, small ints, missing keys)', async () => {
    same(await signL1Action(KEY, { type: 'createSubAccount', name: 'example' }, 0, true), '0x51096fe3239421d16b671e192f574ae24ae14329099b6db28e479b86cdd6caa7', '0xb71f7d293af92d3772572afb8b102d167a7cef7473388286bc01f52a5c5b423', 27)
    same(await signL1Action(KEY, { type: 'subAccountTransfer', subAccountUser: '0x1d9470d4b963f552e6f671a81619d395877bf409', isDeposit: true, usd: 10 }, 0, false), '0xe26574013395ad55ee2f4e0575310f003c5bb3351b5425482e2969fa51543927', '0xefb08999196366871f919fd0e138b3a7f30ee33e678df7cfaf203e25f0a4278', 28)
    same(await signL1Action(KEY, { type: 'scheduleCancel' }, 0, true), '0x6cdfb286702f5917e76cd9b3b8bf678fcc49aec194c02a73e6d4f16891195df9', '0x6557ac307fa05d25b8d61f21fb8a938e703b3d9bf575f6717ba21ec61261b2a0', 27)
    same(await signL1Action(KEY, { type: 'scheduleCancel', time: 123456789 }, 0, false), '0x4e4f2dbd4107c69783e251b7e1057d9f2b9d11cee213441ccfa2be63516dc5bc', '0x706c656b23428c8ba356d68db207e11139ede1670481a9e01ae2dfcdb0e1a678', 27)
  })
  it('user-signed: usdSend and withdraw3 (test_sign_usd_transfer_action, test_sign_withdraw_from_bridge_action)', async () => {
    const msg = () => ({ destination: '0x5e9ee1089755c3435139848e47e6635505d5a13a', amount: '1', time: 1687816341423 })
    same(await signUserAction(KEY, 'HyperliquidTransaction:UsdSend', msg(), false), '0x637b37dd731507cdd24f46532ca8ba6eec616952c56218baeff04144e4a77073', '0x11a6a24900e6e314136d2592e2f8d502cd89b7c15b198e1bee043c9589f9fad7', 27)
    const w: Record<string, unknown> = { ...msg(), type: 'withdraw3' }
    same(await signUserAction(KEY, 'HyperliquidTransaction:Withdraw', w, false), '0x8363524c799e90ce9bc41022f7c39b4e9bdba786e5f9c72b20e43e1462c37cf9', '0x58b1411a775938b83e29182e8ef74975f9054c8e97ebf5ec2dc8d51bfc893881', 28)
    // the action that is posted carries the chain fields it was signed with
    expect(w.signatureChainId).toBe('0x66eee')
    expect(w.hyperliquidChain).toBe('Testnet')
  })
})

describe('order wire', () => {
  it('float_to_wire', () => {
    expect(floatToWire(100)).toBe('100')
    expect(floatToWire(1670.1)).toBe('1670.1')
    expect(floatToWire(0.0147)).toBe('0.0147')
    expect(floatToWire(-0)).toBe('0')
    expect(() => floatToWire(0.000000001)).toThrow()
  })
  it('prices: 5 significant figures, at most 6 - szDecimals decimals, integers kept', () => {
    expect(roundPx(63745.5, 5)).toBe(63746)
    expect(roundPx(63745, 5)).toBe(63745)
    expect(roundPx(123456, 5)).toBe(123456)
    expect(roundPx(1.234567, 0)).toBe(1.2346)
    expect(roundPx(0.000123456, 0)).toBe(0.000123)
    expect(roundPx(3021.456, 4)).toBe(3021.5)
    expect(validPx('63746', 5)).toBe(true)
    expect(validPx('1.2346', 0)).toBe(true)
    expect(validPx('1.23456', 0)).toBe(false)
    expect(validPx('3021.46', 4)).toBe(false)
    expect(validPx('0.000123', 0)).toBe(true)
    // every rounded price is valid
    for (const [px, d] of [[60123.77, 5], [2.71828, 1], [0.0045678, 0], [151.239, 2], [99999.5, 3]] as const) expect(validPx(floatToWire(roundPx(px, d)), d)).toBe(true)
  })
  it('sizes round down to the lot', () => {
    expect(floorSz(0.0123456, 5)).toBe(0.01234)
    expect(floorSz(12.999, 0)).toBe(12)
    expect(floorSz(0.3, 1)).toBe(0.3)
  })
  it('market price is mid ± 5% (SDK default slippage)', () => {
    expect(slippagePx(60000, true, 5)).toBe(63000)
    expect(slippagePx(60000, false, 5)).toBe(57000)
    expect(slippagePx(1.23456, true, 0)).toBe(1.2963)
  })
  it('key order of the wire (hashed with msgpack)', () => {
    const w = orderWire({ asset: 0, isBuy: false, px: 57000, sz: 0.001, reduceOnly: true, type: { trigger: { triggerPx: 58000, isMarket: true, tpsl: 'sl' } } })
    expect(Object.keys(w)).toEqual(['a', 'b', 'p', 's', 'r', 't'])
    expect(Object.keys((w.t as any).trigger)).toEqual(['isMarket', 'triggerPx', 'tpsl'])
    expect(JSON.stringify(w)).toBe('{"a":0,"b":false,"p":"57000","s":"0.001","r":true,"t":{"trigger":{"isMarket":true,"triggerPx":"58000","tpsl":"sl"}}}')
  })
})

const BTC: Market = { name: 'BTC', asset: 0, szDecimals: 5, maxLeverage: 40, markPx: 60000, midPx: 60000 }
const acct = (x: Partial<PlanAccount> = {}): PlanAccount => ({ accountValue: 1000, available: 1000, maintenanceUsed: 0, takerRate: 0.00045, makerRate: 0.00015, ...x })

describe('order plan and liquidation estimate', () => {
  it('the docs formula', () => {
    // long 1 BTC at 60000, isolated margin 6000 (10x), l = 1/80: (60000 - 6000) / (1 - 1/80)
    const l = 1 / 80
    const liq = liqPrice({ price: 60000, size: 1, marginAvailable: 6000 - 60000 * l, maxLeverage: 40 })!
    expect(liq).toBeCloseTo((60000 - 6000) / (1 - l), 6)
    // equity at that price equals the maintenance margin
    expect(6000 + (liq - 60000)).toBeCloseTo(liq * l, 6)
    const short = liqPrice({ price: 60000, size: -1, marginAvailable: 6000 - 60000 * l, maxLeverage: 40 })!
    expect(6000 - (short - 60000)).toBeCloseTo(short * l, 6)
    expect(short).toBeGreaterThan(60000)
    // 1x long cannot be liquidated
    expect(liqPrice({ price: 60000, size: 1, marginAvailable: 60000 - 60000 * l, maxLeverage: 40 })).toBeNull()
  })
  it('isolated market long: size, fee, liq below entry; IOC at +5%', () => {
    const p = planOrder(BTC, acct(), { isBuy: true, kind: 'market', marginUsd: 100, leverage: 10, cross: false })
    expect(p.ok).toBe(true)
    expect(p.sz).toBe(0.01666)
    expect(p.notional).toBeCloseTo(999.6, 6)
    expect(p.fee).toBeCloseTo(999.6 * 0.00045, 9)
    expect(p.liqPx!).toBeGreaterThan(53000)
    expect(p.liqPx!).toBeLessThan(60000)
    expect(p.action).toEqual({ type: 'order', orders: [{ a: 0, b: true, p: '63000', s: '0.01666', r: false, t: { limit: { tif: 'Ioc' } } }], grouping: 'na' })
  })
  it('cross: the whole account backs the position, so liq is further than isolated', () => {
    const iso = planOrder(BTC, acct(), { isBuy: true, kind: 'market', marginUsd: 100, leverage: 10, cross: false })
    const cross = planOrder(BTC, acct(), { isBuy: true, kind: 'market', marginUsd: 100, leverage: 10, cross: true })
    expect(cross.liqPx!).toBeLessThan(iso.liqPx!)
  })
  it('TP/SL go with the order as normalTpsl, reduce-only market triggers', () => {
    const p = planOrder(BTC, acct(), { isBuy: false, kind: 'limit', limitPx: 61000, marginUsd: 50, leverage: 5, cross: true, tp: 55000, sl: 63000 })
    expect(p.ok).toBe(true)
    expect(p.action!.grouping).toBe('normalTpsl')
    expect(p.action!.orders.map((o) => [o.b, o.r, o.t])).toEqual([
      [false, false, { limit: { tif: 'Gtc' } }],
      [true, true, { trigger: { isMarket: true, triggerPx: '55000', tpsl: 'tp' } }],
      [true, true, { trigger: { isMarket: true, triggerPx: '63000', tpsl: 'sl' } }]
    ])
  })
  it('refuses obviously wrong orders', () => {
    expect(planOrder(BTC, acct(), { isBuy: true, kind: 'market', marginUsd: 0.5, leverage: 10, cross: true }).problem).toMatch(/minimum position is \$10/)
    expect(planOrder(BTC, acct({ available: 20 }), { isBuy: true, kind: 'market', marginUsd: 30, leverage: 2, cross: true }).problem).toMatch(/available margin/)
    expect(planOrder(BTC, acct(), { isBuy: true, kind: 'market', marginUsd: 30, leverage: 41, cross: true }).problem).toMatch(/Leverage/)
    expect(planOrder({ ...BTC, onlyIsolated: true }, acct(), { isBuy: true, kind: 'market', marginUsd: 30, leverage: 3, cross: true }).problem).toMatch(/Isolated margin only/)
    expect(planOrder(BTC, acct(), { isBuy: true, kind: 'market', marginUsd: 30, leverage: 3, cross: true, tp: 50000 }).problem).toMatch(/TP/)
    expect(planOrder(BTC, acct(), { isBuy: true, kind: 'market', marginUsd: 100, leverage: 20, cross: false, sl: 50000 }).problem).toMatch(/liquidation price/)
    expect(planOrder(BTC, acct(), { isBuy: true, kind: 'limit', marginUsd: 30, leverage: 3, cross: true }).problem).toMatch(/Enter a price/)
  })
  it('close and position TP/SL', () => {
    expect(closeAction(BTC, -0.5)).toEqual({ type: 'order', orders: [{ a: 0, b: true, p: '63000', s: '0.5', r: true, t: { limit: { tif: 'Ioc' } } }], grouping: 'na' })
    const t = positionTpslAction(BTC, 0.5, 70000, 50000)
    expect(t.action!.grouping).toBe('positionTpsl')
    expect(t.action!.orders.every((o) => o.r && o.b === false && o.s === '0.5')).toBe(true)
    expect(positionTpslAction(BTC, 0.5, 50000).problem).toMatch(/TP/)
  })
})

describe('deposit route', () => {
  const ARB = { chain: 'evm' as const, chainId: 42161, token: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831' }
  const BASE = { chain: 'evm' as const, chainId: 8453, token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' }
  const ETH = { chain: 'evm' as const, chainId: 1, token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' }
  const SOL = { chain: 'solana' as const, token: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' }
  it('the bridge address is the documented one', () => expect(getAddress(HL_BRIDGE)).toBe(getAddress('0x2df1c51e09aecf9cacb7bc98cb1742757f163df7')))
  it('never below 5 USDC', () => expect(depositRoute(4.99, [{ ...ARB, amount: 100 }])).toEqual({ kind: 'none', reason: 'Minimum 5 USDC' }))
  it('Arbitrum USDC goes straight in', () => expect(depositRoute(50, [{ ...ARB, amount: 50 }, { ...BASE, amount: 500 }])).toEqual({ kind: 'direct' }))
  it('else the cheapest network that holds it all, Ethereum last', () => {
    expect(depositRoute(50, [{ ...ARB, amount: 10 }, { ...ETH, amount: 500 }, { ...BASE, amount: 100 }])).toEqual({ kind: 'route', from: { ...BASE, amount: 100 } })
    expect(depositRoute(50, [{ ...ETH, amount: 500 }, { ...SOL, amount: 60 }])).toEqual({ kind: 'route', from: { ...SOL, amount: 60 } })
    expect(depositRoute(50, [{ ...ETH, amount: 500 }])).toEqual({ kind: 'route', from: { ...ETH, amount: 500 } })
  })
  it('USDC.e on Arbitrum is never a source, and a routed deposit leaves room for the route', () => {
    expect(depositRoute(50, [{ chain: 'evm', chainId: 42161, token: '0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8', amount: 500 }]).kind).toBe('none')
    expect(depositRoute(50, [{ ...BASE, amount: 50 }]).kind).toBe('none')
    expect(depositRoute(50, [{ ...BASE, amount: 20 }])).toEqual({ kind: 'none', reason: 'Not enough USDC' })
    expect(depositRoute(5.5, [{ ...BASE, amount: 50 }]).kind).toBe('none')
    expect(depositRoute(50, [{ ...BASE, amount: 30 }, { ...ETH, amount: 30 }])).toEqual({ kind: 'none', reason: 'No single network has this much USDC' })
  })
})

describe('/info answers (recorded)', () => {
  it('metaAndAssetCtxs', () => {
    const m = parseMarkets(rec('meta-and-ctxs.json'))
    const raw = rec('meta-and-ctxs.json')[0].universe
    expect(m.length).toBe(raw.filter((u: any) => !u.isDelisted).length)
    const btc = m.find((x) => x.name === 'BTC')!
    expect(btc.asset).toBe(0)
    expect(btc.szDecimals).toBe(5)
    expect(btc.maxLeverage).toBe(40)
    expect(btc.markPx).toBeGreaterThan(1000)
    expect(btc.change24h).toBeCloseTo(btc.markPx / btc.prevDayPx! - 1, 12)
    expect(typeof btc.funding).toBe('number')
    // the asset id is the index in the universe, delisted markets included
    const sol = m.find((x) => x.name === 'SOL')!
    expect(raw[sol.asset].name).toBe('SOL')
    expect(m.some((x) => x.name === 'MATIC')).toBe(false)
  })
  it('clearinghouseState of a dummy address, and a position in the documented shape', () => {
    const a = parseAccount(rec('state-dummy.json'))
    expect(a.accountValue).toBe(0.1)
    expect(a.withdrawable).toBe(0.1)
    expect(a.positions).toEqual([])
    const withPos = parseAccount({
      marginSummary: { accountValue: '1000.5', totalNtlPos: '600.0', totalRawUsd: '400.5', totalMarginUsed: '60.0' },
      crossMaintenanceMarginUsed: '7.5',
      withdrawable: '900.25',
      assetPositions: [{ type: 'oneWay', position: { coin: 'ETH', szi: '-0.2', leverage: { type: 'isolated', value: 10, rawUsd: '660.0' }, entryPx: '3000.0', positionValue: '600.0', unrealizedPnl: '12.5', returnOnEquity: '0.2083', liquidationPx: '3270.1', marginUsed: '60.0', maxLeverage: 25, cumFunding: { allTime: '0', sinceOpen: '0', sinceChange: '0' } } }],
      time: 1
    })
    expect(withPos.positions[0]).toMatchObject({ coin: 'ETH', szi: -0.2, entryPx: 3000, unrealizedPnl: 12.5, liquidationPx: 3270.1, leverage: { type: 'isolated', value: 10 }, maxLeverage: 25 })
    expect(withPos.upnl).toBe(12.5)
    expect(withPos.maintenanceUsed).toBe(7.5)
  })
  it('frontendOpenOrders, userFills, userFees, activeAssetData, extraAgents', () => {
    expect(parseOrders(rec('orders-dummy.json'))).toEqual([])
    expect(parseOrders([{ coin: 'BTC', side: 'A', limitPx: '70000.0', sz: '0.001', oid: 7, timestamp: 2, origSz: '0.001', orderType: 'Take Profit Market', triggerPx: '69000.0', isTrigger: true, reduceOnly: true, isPositionTpsl: true }])[0]).toMatchObject({ isBuy: false, tpsl: 'tp', triggerPx: 69000, isPositionTpsl: true })
    // the dummy's only fill is a spot dust conversion: not a perp fill
    expect(parseFills(rec('fills-dummy.json'))).toEqual([])
    expect(parseFills([{ coin: 'ETH', px: '3000', sz: '0.1', side: 'B', time: 5, dir: 'Open Long', closedPnl: '0.0', hash: '0x', oid: 1, crossed: true, fee: '0.135', tid: 9, feeToken: 'USDC' }])[0]).toMatchObject({ isBuy: true, dir: 'Open Long', fee: 0.135 })
    expect(parseFees(rec('fees-dummy.json'))).toEqual({ takerRate: 0.00045, makerRate: 0.00015 })
    expect(parseAssetData(rec('asset-data-dummy.json'))).toEqual({ leverage: { type: 'cross', value: 20 }, availableBuy: 0.1, availableSell: 0.1 })
    expect(parseAgents([{ name: 'QWallet', address: '0xAbC0000000000000000000000000000000000001', validUntil: 1 }])).toEqual([{ name: 'QWallet', address: '0xabc0000000000000000000000000000000000001', validUntil: 1 }])
  })
  it('candleSnapshot and live candles', () => {
    const c = parseCandles(rec('candles-btc-1h.json'))
    expect(c.length).toBeGreaterThan(20)
    expect(c.every((x, i) => i === 0 || x.t > c[i - 1].t)).toBe(true)
    expect(c.every((x) => x.h >= x.l && x.h >= x.o && x.h >= x.c)).toBe(true)
    const last = c[c.length - 1]
    expect(mergeCandle(c, { ...last, c: 1 }).at(-1)!.c).toBe(1)
    expect(mergeCandle(c, { ...last, t: last.t + 3_600_000 }, 60).at(-1)!.t).toBe(last.t + 3_600_000)
  })
  it('socket messages go to their subscription', () => {
    expect(matches({ type: 'activeAssetCtx', coin: 'BTC' }, { channel: 'activeAssetCtx', data: { coin: 'ETH', ctx: {} } })).toBe(false)
    expect(matches({ type: 'activeAssetCtx', coin: 'BTC' }, { channel: 'activeAssetCtx', data: { coin: 'BTC', ctx: {} } })).toBe(true)
    expect(matches({ type: 'candle', coin: 'BTC', interval: '1h' }, { channel: 'candle', data: { s: 'BTC', i: '15m' } })).toBe(false)
    expect(matches({ type: 'clearinghouseState', user: '0xAB', dex: '' }, { channel: 'clearinghouseState', data: { user: '0xab', dex: '', clearinghouseState: {} } })).toBe(true)
  })
})
