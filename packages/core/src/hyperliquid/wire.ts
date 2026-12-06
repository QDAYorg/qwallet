// Hyperliquid perp orders in wire form, and the numbers the order panel shows before anything is signed.
// Sources:
//  - wire format and number strings: hyperliquid-python-sdk hyperliquid/utils/signing.py (float_to_wire,
//    order_request_to_order_wire, order_wires_to_order_action, order_type_to_wire) and the exchange endpoint docs
//    https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint
//  - prices: at most 5 significant figures and at most 6 - szDecimals decimals for perps, integers always allowed;
//    sizes rounded to szDecimals (docs: for-developers/api/tick-and-lot-size; SDK exchange.py _slippage_price)
//  - market orders: an aggressive IOC limit at mid ± 5% (SDK exchange.py DEFAULT_SLIPPAGE, market_open, market_close)
//  - minimum order value $10 (exchange endpoint docs: "Order must have minimum value of $10.")
//  - liquidation price: liq = price - side * margin_available / size / (1 - l * side), l = 1 / maintenance leverage,
//    maintenance margin = half the initial margin at max leverage (docs: trading/liquidations)

export const MARKET_SLIPPAGE = 0.05
/** trigger (TP/SL) market orders: how far the fill may go past the trigger price */
export const TRIGGER_SLIPPAGE = 0.1
export const MIN_NOTIONAL = 10
const PERP_MAX_DECIMALS = 6

/** signing.py float_to_wire: at most 8 decimals, no trailing zeros, never "-0"; a value that would round is refused. */
export function floatToWire(x: number): string {
  if (!Number.isFinite(x)) throw new Error('Invalid number')
  const r = x.toFixed(8)
  if (Math.abs(Number(r) - x) >= 1e-12) throw new Error('The number gets rounded: ' + x)
  let s = r.replace(/0+$/, '').replace(/\.$/, '')
  if (s === '-0') s = '0'
  return s
}

const decimals = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d
/** A valid perp price: 5 significant figures, then at most 6 - szDecimals decimals (SDK _slippage_price); integers stay. */
export function roundPx(px: number, szDecimals: number): number {
  if (!(px > 0)) throw new Error('Invalid price')
  if (Number.isInteger(px)) return px
  return decimals(Number(px.toPrecision(5)), Math.max(0, PERP_MAX_DECIMALS - szDecimals))
}
/** Whether a price string is one Hyperliquid takes for this market. */
export function validPx(px: string, szDecimals: number): boolean {
  const x = Number(px)
  if (!(x > 0)) return false
  if (Number.isInteger(x)) return true
  const [, frac = ''] = px.split('.')
  if (frac.length > PERP_MAX_DECIMALS - szDecimals) return false
  return px.replace('.', '').replace(/^0+/, '').length <= 5
}
/** A size rounded down to the market's lot (never more than asked for). */
export const floorSz = (sz: number, szDecimals: number) => Math.floor(sz * 10 ** szDecimals + 1e-9) / 10 ** szDecimals

/** The aggressive limit price of a market order: mid ± slippage, rounded as a valid price (SDK _slippage_price). */
export const slippagePx = (mid: number, isBuy: boolean, szDecimals: number, slippage = MARKET_SLIPPAGE) => roundPx(mid * (isBuy ? 1 + slippage : 1 - slippage), szDecimals)

export type Tif = 'Gtc' | 'Ioc' | 'Alo'
export type OrderTypeWire = { limit: { tif: Tif } } | { trigger: { isMarket: boolean; triggerPx: string; tpsl: 'tp' | 'sl' } }
// a type, not an interface: it must fit msgpack's Packable (implicit index signature)
export type OrderWire = {
  a: number
  b: boolean
  p: string
  s: string
  r: boolean
  t: OrderTypeWire
  c?: string
}
export type Grouping = 'na' | 'normalTpsl' | 'positionTpsl'

export interface OrderReq {
  asset: number
  isBuy: boolean
  px: number
  sz: number
  reduceOnly: boolean
  type: { limit: { tif: Tif } } | { trigger: { triggerPx: number; isMarket: boolean; tpsl: 'tp' | 'sl' } }
  cloid?: string
}
/** signing.py order_request_to_order_wire, key order and all (it is hashed with msgpack). */
export function orderWire(o: OrderReq): OrderWire {
  const t: OrderTypeWire = 'limit' in o.type ? { limit: { tif: o.type.limit.tif } } : { trigger: { isMarket: o.type.trigger.isMarket, triggerPx: floatToWire(o.type.trigger.triggerPx), tpsl: o.type.trigger.tpsl } }
  const w: OrderWire = { a: o.asset, b: o.isBuy, p: floatToWire(o.px), s: floatToWire(o.sz), r: o.reduceOnly, t }
  if (o.cloid) w.c = o.cloid
  return w
}
export const orderAction = (orders: OrderWire[], grouping: Grouping = 'na') => ({ type: 'order', orders, grouping })
export const cancelAction = (cancels: { asset: number; oid: number }[]) => ({ type: 'cancel', cancels: cancels.map((c) => ({ a: c.asset, o: c.oid })) })
export const leverageAction = (asset: number, isCross: boolean, leverage: number) => ({ type: 'updateLeverage', asset, isCross, leverage })

export interface Market {
  name: string
  /** index in meta.universe: the asset id of orders */
  asset: number
  szDecimals: number
  maxLeverage: number
  onlyIsolated?: boolean
  markPx: number
  midPx?: number
  prevDayPx?: number
  /** hourly funding rate */
  funding?: number
  dayNtlVlm?: number
}

export interface PlanAccount {
  accountValue: number
  /** what can back a new position (activeAssetData.availableToTrade, else withdrawable) */
  available: number
  maintenanceUsed: number
  /** the market's open position, signed (long > 0), and its entry price */
  position?: { szi: number; entryPx: number }
  takerRate: number
  makerRate: number
}
export interface OrderForm {
  isBuy: boolean
  kind: 'market' | 'limit'
  /** the USDC put up as margin; the position is margin × leverage */
  marginUsd: number
  leverage: number
  cross: boolean
  limitPx?: number
  tp?: number
  sl?: number
}
export interface OrderPlan {
  ok: boolean
  /** why it cannot be placed, in the UI's words */
  problem?: string
  px: number
  sz: number
  notional: number
  fee: number
  liqPx: number | null
  action?: ReturnType<typeof orderAction>
}

/** Maintenance fraction l = 1 / (2 × max leverage) (docs: maintenance margin is half the initial margin at max leverage). */
export const maintenanceOf = (maxLeverage: number) => 1 / (2 * maxLeverage)

/**
 * The docs' liquidation price: price - side × margin_available / |size| / (1 - l × side). null when the position
 * cannot be liquidated (the result is not above zero).
 */
export function liqPrice(o: { price: number; size: number; marginAvailable: number; maxLeverage: number }): number | null {
  if (!o.size) return null
  const side = o.size > 0 ? 1 : -1
  const l = maintenanceOf(o.maxLeverage)
  const px = o.price - (side * o.marginAvailable) / Math.abs(o.size) / (1 - l * side)
  return px > 0 && Number.isFinite(px) ? px : null
}

/**
 * The order the panel would send, with what it shows before the button: size, fee, estimated liquidation price,
 * and a refusal for an obviously wrong order (below $10, above the available margin, a leverage the market does not
 * allow, TP/SL on the wrong side). Nothing here touches the network.
 */
export function planOrder(m: Market, a: PlanAccount, f: OrderForm): OrderPlan {
  const ref = m.midPx || m.markPx
  const no = (problem: string, extra: Partial<OrderPlan> = {}): OrderPlan => ({ ok: false, problem, px: 0, sz: 0, notional: 0, fee: 0, liqPx: null, ...extra })
  if (!(ref > 0)) return no('No price')
  const lev = Math.floor(f.leverage)
  if (!(lev >= 1 && lev <= m.maxLeverage)) return no(`Leverage from 1 to ${m.maxLeverage}`)
  if (f.cross && m.onlyIsolated) return no('Isolated margin only')
  const px = f.kind === 'market' ? slippagePx(ref, f.isBuy, m.szDecimals) : f.limitPx && f.limitPx > 0 ? roundPx(f.limitPx, m.szDecimals) : 0
  if (!px) return no('Enter a price')
  const fillPx = f.kind === 'market' ? ref : px
  const sz = floorSz((f.marginUsd * lev) / fillPx, m.szDecimals)
  const notional = sz * fillPx
  const fee = notional * (f.kind === 'market' ? a.takerRate : a.makerRate)
  const side = f.isBuy ? 1 : -1
  // the position after the fill: an open one in the same market adds up (cross), an isolated one is its own margin
  const l = maintenanceOf(m.maxLeverage)
  let liqPx: number | null
  if (f.cross) {
    const before = a.position?.szi || 0
    const after = before + side * sz
    const entry = after && Math.sign(after) === Math.sign(before) && before ? (Math.abs(before) * (a.position!.entryPx || fillPx) + sz * fillPx) / (Math.abs(before) + sz) : fillPx
    const maintOther = Math.max(0, a.maintenanceUsed - (before ? Math.abs(before) * fillPx * l : 0))
    liqPx = liqPrice({ price: entry, size: after, marginAvailable: a.accountValue - fee - maintOther - Math.abs(after) * entry * l, maxLeverage: m.maxLeverage })
  } else {
    const margin = notional / lev
    liqPx = liqPrice({ price: fillPx, size: side * sz, marginAvailable: margin - notional * l, maxLeverage: m.maxLeverage })
  }
  const base = { px, sz, notional, fee, liqPx }
  if (!(f.marginUsd > 0)) return no('Enter an amount', base)
  if (f.marginUsd + fee > a.available + 1e-9) return no('More than the available margin', base)
  if (!(sz > 0) || notional < MIN_NOTIONAL) return no(`The minimum position is $${MIN_NOTIONAL}`, base)
  // a limit far on the wrong side would fill at once as a taker: only resting limits are taken as limits
  if (f.kind === 'limit' && (f.isBuy ? px > ref * 1.5 : px < ref * 0.5)) return no('The price is too far from the market', base)
  const orders: OrderWire[] = [orderWire({ asset: m.asset, isBuy: f.isBuy, px, sz, reduceOnly: false, type: { limit: { tif: f.kind === 'market' ? 'Ioc' : 'Gtc' } } })]
  const entry = fillPx
  if (f.tp) {
    if (f.isBuy ? f.tp <= entry : f.tp >= entry) return no(f.isBuy ? 'TP must be above the entry price' : 'TP must be below the entry price', base)
    orders.push(triggerWire(m, !f.isBuy, sz, f.tp, 'tp'))
  }
  if (f.sl) {
    if (f.isBuy ? f.sl >= entry : f.sl <= entry) return no(f.isBuy ? 'SL must be below the entry price' : 'SL must be above the entry price', base)
    if (liqPx && (f.isBuy ? f.sl <= liqPx : f.sl >= liqPx)) return no('SL is past the liquidation price', base)
    orders.push(triggerWire(m, !f.isBuy, sz, f.sl, 'sl'))
  }
  return { ok: true, ...base, action: orderAction(orders, orders.length > 1 ? 'normalTpsl' : 'na') }
}

/** A reduce-only market trigger (TP or SL) that closes `sz` of a position; its limit is the trigger ± 10%. */
export function triggerWire(m: Pick<Market, 'asset' | 'szDecimals'>, isBuy: boolean, sz: number, trigger: number, tpsl: 'tp' | 'sl'): OrderWire {
  const triggerPx = roundPx(trigger, m.szDecimals)
  return orderWire({ asset: m.asset, isBuy, px: slippagePx(triggerPx, isBuy, m.szDecimals, TRIGGER_SLIPPAGE), sz, reduceOnly: true, type: { trigger: { triggerPx, isMarket: true, tpsl } } })
}

/** "Close": the whole position as a reduce-only IOC at mid ± 5% (SDK market_close). */
export function closeAction(m: Market, szi: number) {
  const isBuy = szi < 0
  const sz = Math.abs(szi)
  return orderAction([orderWire({ asset: m.asset, isBuy, px: slippagePx(m.midPx || m.markPx, isBuy, m.szDecimals), sz, reduceOnly: true, type: { limit: { tif: 'Ioc' } } })])
}

/** "Close all": every position as its own reduce-only IOC at mid ± 5%, in one order action (markets it cannot price are left out). */
export function closeAllAction(markets: Market[], positions: { coin: string; szi: number }[]) {
  const orders: OrderWire[] = []
  for (const p of positions) {
    const m = markets.find((x) => x.name === p.coin)
    if (!m || !p.szi || !((m.midPx || m.markPx) > 0)) continue
    orders.push(closeAction(m, p.szi).orders[0])
  }
  return orders.length ? orderAction(orders) : null
}

/** TP/SL of an open position (grouping positionTpsl): each set price must be on its own side of the mark. */
export function positionTpslAction(m: Market, szi: number, tp?: number, sl?: number): { action?: ReturnType<typeof orderAction>; problem?: string } {
  const long = szi > 0
  const mark = m.markPx
  const orders: OrderWire[] = []
  if (tp) {
    if (long ? tp <= mark : tp >= mark) return { problem: long ? 'TP must be above the current price' : 'TP must be below the current price' }
    orders.push(triggerWire(m, !long, Math.abs(szi), tp, 'tp'))
  }
  if (sl) {
    if (long ? sl >= mark : sl <= mark) return { problem: long ? 'SL must be below the current price' : 'SL must be above the current price' }
    orders.push(triggerWire(m, !long, Math.abs(szi), sl, 'sl'))
  }
  if (!orders.length) return { problem: 'Enter TP or SL' }
  return { action: orderAction(orders, 'positionTpsl') }
}
