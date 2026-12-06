// "Perps" on Android: the line on Home and the DeFi tab, and the trading window for Hyperliquid perps, laid out
// like an exchange's mobile futures screen. Top: the market (a search sheet of every perp) and the menu (deposit,
// withdrawal, the trading key). The last price large, 24h change / high / low / volume, funding with the countdown to
// the next hourly payment, open interest. Tabs "Chart" (a tall candle chart: pan, pinch, crosshair, timeframes, MA /
// EMA, volume, lines of the position and its orders; full screen on a tap), "Order book" (the live order book, a tap fills
// the limit price) and "Trades" (live prints). Below: Positions (live PnL / ROE, TP/SL edited in place, close with a
// second tap, "Close all") / Orders / History. A bar at the bottom with "Long" and "Short" opens the order ticket:
// Market / Limit, margin with % of what is available, leverage, TP/SL, the liquidation price and fee live.
// Live over the socket while open, the last state kept for the next opening (cache.ts). Mainnet only. Nothing is
// sent without a tap.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, FlatList, Modal, PanResponder, Pressable, ScrollView, TextInput, useWindowDimensions, View } from 'react-native'
import { usdCents } from '@qwallet/core/defi'
import {
  closeAction,
  closeAllAction,
  countdown,
  dayRange,
  HlSocket,
  INTERVAL_MS,
  isInterval,
  livePnl,
  loadAccount,
  loadAssetData,
  loadCandles,
  loadFees,
  loadFills,
  loadMarkets,
  loadOlderCandles,
  loadOrders,
  maintenanceOf,
  mergeCandle,
  mergeOlder,
  mergeTrades,
  nextFunding,
  parseAccount,
  parseCandle,
  parseCtx,
  parseFills,
  parseTrades,
  planOrder,
  positionTpslAction,
  WITHDRAW_FEE,
  MIN_DEPOSIT,
  type Candle,
  type HlAccount,
  type HlFill,
  type HlOrder,
  type HlPosition,
  type HlTrade,
  type Interval,
  type MarketRow
} from '@qwallet/core/hyperliquid'
import { vc } from './cache'
import { Updating } from './cached-view'
import { Dim, Row, errText, useBack } from './parts'
import { BookPane, TradesPane } from './perps-book'
import { Chart, MA_COLORS, type ChartLine, type Indicator } from './perps-chart'
import { agentStatus, cancelOrders, clearDepositJob, depositJob, enableTrading, keepSummary, loadSummary, NoAgent, onDepositJob, perpsOwner, perpsRefusal, perpsUser, revokeTrading, routeOf, setLeverage, startDeposit, trade, withdraw, type DepositJob, type PerpsSummary } from './perps-flow'
import { ago, clean, compact, num, pct, px, signed, sz, tone } from './perps-fmt'
import { Feed, useFeed, useNow } from './perps-live'
import { SvgXml } from 'react-native-svg'
import { SvgCss } from 'react-native-svg/css'
import { Backdrop, Btn, C, F, Icon, Metal, Note, PAD, T, TokenIcon, hasLogo, sc, st, useKeyboardInset } from './ui'
import type { Asset, Store } from './wallet'

export { px } from './perps-fmt'

/* ---------------- the line on Home and DeFi ---------------- */
/** "Perps": the Hyperliquid account value and the open positions' unrealised PnL. */
export function PerpsEntry({ s, open, first }: { s: Store; open: () => void; first?: boolean }) {
  const owner = perpsOwner(s)
  const [v, setV] = useState<PerpsSummary | null>(null)
  useEffect(() => {
    if (!owner) return
    let live = true
    let got = false
    void vc.read<PerpsSummary>('perps-sum', owner, 0).then((c) => live && !got && c && setV(c.v), () => undefined)
    loadSummary(s).then(
      (x) => ((got = true), live && setV(x)),
      () => undefined
    )
    return () => void (live = false)
  }, [owner?.id])
  if (!owner) return null
  const has = !!v && (v.accountValue > 0 || v.positions > 0)
  return (
    <Row first={first} onPress={open}>
      <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="chart" size={18} color={C.text} />
      </View>
      <View style={{ flex: 1 }}>
        <T w="s">Perps</T>
        <Dim>{has && v!.positions ? `${v!.positions} ${v!.positions === 1 ? 'position' : 'positions'} · Hyperliquid` : 'Hyperliquid'}</Dim>
      </View>
      {has ? (
        <View style={{ alignItems: 'flex-end' }}>
          <T w="s">{usdCents(v!.accountValue)}</T>
          {v!.positions ? <T style={{ fontSize: 13, color: tone(v!.upnl) }}>{signed(v!.upnl)}</T> : null}
        </View>
      ) : null}
      <Icon name="next" size={16} color={C.text3} />
    </Row>
  )
}

/* ---------------- live data ---------------- */
interface Kept {
  coin: string
  interval: Interval
  indicator?: Indicator
  markets: MarketRow[]
  account: HlAccount | null
  orders: HlOrder[]
  fills: HlFill[]
}
const DEFAULT: Kept = { coin: 'BTC', interval: '1h', indicator: 'ma', markets: [], account: null, orders: [], fills: [] }
/** the first page of candles, and each older page loaded as the chart pans left */
const PAGE = 300

function useTrading(s: Store) {
  const user = perpsUser(s)!
  const owner = perpsOwner(s)!
  const [k, setK] = useState<Kept>(DEFAULT)
  const [candles, setCandles] = useState<Candle[]>([])
  const [day, setDay] = useState<Candle[]>([])
  const [fees, setFees] = useState({ takerRate: 0.00045, makerRate: 0.00015 })
  const [asset, setAsset] = useState<Awaited<ReturnType<typeof loadAssetData>> | null>(null)
  const [updating, setUpdating] = useState(true)
  const [error, setError] = useState('')
  const [sock, setSock] = useState<HlSocket | null>(null)
  const sockRef = useRef<HlSocket | null>(null)
  const fresh = useRef(false)
  // fast data outside React state: only the parts showing it re-render
  const trades = useMemo(() => new Feed<HlTrade[]>([]), [])
  const marks = useMemo(() => new Feed<Record<string, number>>({}), [])
  const patch = (p: Partial<Kept>) => setK((x) => ({ ...x, ...p }))

  const reloadAccount = () => loadAccount(user).then((account) => (patch({ account }), keepSummary(s, account)), () => undefined)
  const reloadOrders = () => loadOrders(user).then((orders) => patch({ orders }), () => undefined)
  const reloadAsset = (coin: string) => loadAssetData(user, coin).then(setAsset, () => undefined)
  const refresh = async () => {
    setUpdating(true)
    try {
      const [markets, account, orders, fills, f] = await Promise.all([loadMarkets(), loadAccount(user), loadOrders(user), loadFills(user), loadFees(user).catch(() => fees)])
      fresh.current = true
      setFees(f)
      setError('')
      keepSummary(s, account)
      setK((x) => ({ ...x, markets, account, orders, fills: fills.slice(0, 50) }))
    } catch (e) {
      setError(errText(e) || 'Hyperliquid did not respond')
    } finally {
      setUpdating(false)
    }
  }

  // the last state at once, then the network's
  useEffect(() => {
    let live = true
    void vc.read<Kept>('perps', owner, 0).then((c) => live && c && !fresh.current && setK({ ...DEFAULT, ...c.v, interval: isInterval(c.v.interval) ? c.v.interval : DEFAULT.interval }), () => undefined)
    void refresh()
    const sk = new HlSocket()
    sockRef.current = sk
    setSock(sk)
    const offs = [
      sk.on({ type: 'clearinghouseState', user }, (d) => d?.clearinghouseState && patch({ account: parseAccount(d.clearinghouseState) })),
      sk.on({ type: 'orderUpdates', user }, () => void reloadOrders()),
      sk.on({ type: 'userFills', user }, (d) => {
        if (d?.isSnapshot) return
        const add = parseFills(d)
        if (add.length) setK((x) => ({ ...x, fills: [...add, ...x.fills.filter((f) => !add.some((a) => a.tid === f.tid))].slice(0, 50) }))
        void reloadAccount()
      })
    ]
    // the socket's account push is the main source; this catches anything it missed
    const t = setInterval(() => void reloadAccount(), 20_000)
    return () => {
      live = false
      clearInterval(t)
      offs.forEach((f) => f())
      sk.close()
    }
  }, [user])

  const acct = k.account
  // what a market can take changes with the account (a deposit, a fill): read it again
  useEffect(() => {
    if (acct) void reloadAsset(k.coin)
  }, [acct?.withdrawable, acct?.accountValue, acct?.positions.length])
  // the market: its live numbers and what the account has for it
  useEffect(() => {
    const sk = sockRef.current
    if (!sk) return
    setAsset(null)
    void reloadAsset(k.coin)
    const off = sk.on({ type: 'activeAssetCtx', coin: k.coin }, (d) => {
      if (d?.coin !== k.coin || !d.ctx) return
      const ctx = parseCtx(d.ctx)
      setK((x) => ({ ...x, markets: x.markets.map((m) => (m.name === k.coin ? { ...m, ...ctx } : m)) }))
    })
    return off
  }, [k.coin, user])
  // the market's prints (the last price and "Trades")
  useEffect(() => {
    const sk = sockRef.current
    if (!sk) return
    const coin = k.coin
    trades.set([])
    return sk.on({ type: 'trades', coin }, (d) => {
      const add = parseTrades(d).filter((x) => x.coin === coin)
      if (add.length) trades.set(mergeTrades(trades.get(), add, 60))
    })
  }, [k.coin, user])
  // marks of the coins with a position: live PnL / ROE
  const posCoins = (acct?.positions || []).map((p) => p.coin).sort().join(',')
  useEffect(() => {
    const sk = sockRef.current
    if (!sk || !posCoins) return
    const offs = posCoins.split(',').map((coin) =>
      sk.on({ type: 'activeAssetCtx', coin }, (d) => {
        const mark = Number(d?.ctx?.markPx)
        if (d?.coin === coin && mark > 0) marks.set({ ...marks.get(), [coin]: mark })
      })
    )
    return () => offs.forEach((f) => f())
  }, [posCoins, user])
  // the 24h high / low: quarter-hour candles of the last day, again every 5 minutes
  useEffect(() => {
    let live = true
    setDay([])
    const get = () => loadCandles(k.coin, '15m', 100).then((c) => live && setDay(c), () => undefined)
    void get()
    const id = setInterval(get, 300_000)
    return () => ((live = false), clearInterval(id))
  }, [k.coin])

  // candles: a first page, the live last candle, older pages as the chart pans left
  const older = useRef({ gen: 0, busy: false, done: false })
  const candlesRef = useRef(candles)
  candlesRef.current = candles
  const chartKey = useRef({ coin: k.coin, interval: k.interval })
  chartKey.current = { coin: k.coin, interval: k.interval }
  useEffect(() => {
    const sk = sockRef.current
    if (!sk) return
    let live = true
    older.current = { gen: older.current.gen + 1, busy: false, done: false }
    setCandles([])
    loadCandles(k.coin, k.interval, PAGE).then((first) => live && setCandles((cur) => cur.reduce((l, c) => mergeCandle(l, c), first)), () => undefined)
    const off = sk.on({ type: 'candle', coin: k.coin, interval: k.interval }, (d) => {
      const c = parseCandle(d)
      if (live && c.t) setCandles((list) => mergeCandle(list, c))
    })
    return () => ((live = false), off())
  }, [k.coin, k.interval, user])
  const loadOlder = useCallback(() => {
    const o = older.current
    const list = candlesRef.current
    if (o.busy || o.done || !list.length) return
    o.busy = true
    const gen = o.gen
    const { coin, interval } = chartKey.current
    const oldest = list[0].t
    loadOlderCandles(coin, interval, oldest, PAGE).then(
      (add) => {
        if (older.current.gen !== gen) return
        o.busy = false
        // Hyperliquid keeps the last 5000 candles: an empty page is the start of what it has
        if (!add.some((c) => c.t < oldest)) o.done = true
        else setCandles((cur) => mergeOlder(cur, add))
      },
      () => void setTimeout(() => older.current.gen === gen && (o.busy = false), 5000)
    )
  }, [])

  // kept for the next opening (a few seconds after the last change)
  useEffect(() => {
    if (!fresh.current) return
    const t = setTimeout(() => void vc.write('perps', owner, { ...k, fills: k.fills.slice(0, 30) }), 1500)
    return () => clearTimeout(t)
  }, [k])

  return { user, k, patch, candles, day, loadOlder, fees, asset, updating, error, refresh, reloadAccount, reloadOrders, reloadAsset, sock, trades, marks }
}

/* ---------------- the window ---------------- */
type Over = null | 'markets' | 'deposit' | 'withdraw' | 'enable' | 'menu'
type Ticket = { side: 'long' | 'short'; limit?: number }
type Say = (t: string, l?: 'ok' | 'block') => void
type WithAgent = (fn: () => Promise<void>) => Promise<void>

export function PerpsScreen({ s, assets, back }: { s: Store; assets: Asset[]; back: () => void }) {
  const t = useTrading(s)
  const { k, patch } = t
  const [over, setOver] = useState<Over>(null)
  const [ticket, setTicket] = useState<Ticket | null>(null)
  const [full, setFull] = useState(false)
  const [picked, setPicked] = useState<number | null>(null)
  const [msg, setMsg] = useState<{ text: string; level: 'ok' | 'block' } | null>(null)
  const [job, setJob] = useState<DepositJob | null>(depositJob())
  const pendingOrder = useRef<(() => Promise<void>) | null>(null)
  const canTrade = !perpsRefusal(s)
  useEffect(() => onDepositJob((j) => (setJob(j), j?.phase === 'done' && void t.reloadAccount())), [])
  useEffect(() => {
    if (!msg) return
    const id = setTimeout(() => setMsg(null), 4000)
    return () => clearTimeout(id)
  }, [msg])
  useEffect(() => setPicked(null), [k.coin])
  useBack(over ? () => setOver(null) : ticket ? () => setTicket(null) : full ? () => setFull(false) : back)

  const m = k.markets.find((x) => x.name === k.coin)
  const position = k.account?.positions.find((p) => p.coin === k.coin)
  const say: Say = (text, level = 'ok') => setMsg({ text, level })

  /** runs `fn` with the agent; with none yet, the one-line confirm first, then `fn` */
  const withAgent: WithAgent = async (fn) => {
    try {
      if ((await agentStatus(t.user)) !== 'ready') throw new NoAgent()
      await fn()
    } catch (e) {
      if (e instanceof NoAgent) {
        pendingOrder.current = fn
        setOver('enable')
      } else {
        const m = errText(e)
        if (m) say(m, 'block')
      }
    }
  }
  const open = (side: 'long' | 'short') => setTicket({ side, limit: picked ?? undefined })

  return (
    <View style={{ flex: 1 }}>
      <TopBar t={t} m={m} canDeposit={canTrade && job?.phase !== 'run'} deposit={() => (clearDepositJob(), setOver('deposit'))} openMarkets={() => setOver('markets')} openMenu={() => setOver('menu')} back={back} />
      <Window s={s} t={t} m={m} position={position} canTrade={canTrade} withAgent={withAgent} say={say} msg={msg} openFull={() => setFull(true)} pick={(x) => setPicked(x)} />
      <BottomBar job={job} canTrade={canTrade && !!m} picked={picked} clearPicked={() => setPicked(null)} open={open} />
      {full ? <FullChart t={t} m={m} position={position} close={() => setFull(false)} /> : null}
      {ticket && m ? (
        <Sheet title={`${m.name} · ${m.maxLeverage}×`} close={() => setTicket(null)} scroll>
          <OrderPanel key={m.name} t={t} m={m} position={position} withAgent={withAgent} say={say} side0={ticket.side} limit0={ticket.limit} done={() => (setTicket(null), setPicked(null))} />
          {msg?.level === 'block' ? <Note level="block" text={msg.text} /> : null}
        </Sheet>
      ) : null}
      {over === 'markets' ? <MarketSheet list={k.markets} cur={k.coin} close={() => setOver(null)} pick={(coin) => (patch({ coin }), setOver(null))} /> : null}
      {over === 'deposit' || over === 'withdraw' ? <FundsSheet s={s} mode={over} assets={assets} account={k.account} close={() => setOver(null)} done={(text) => (setOver(null), text && say(text), void t.reloadAccount())} /> : null}
      {over === 'enable' ? (
        <EnableSheet
          s={s}
          close={() => ((pendingOrder.current = null), setOver(null))}
          done={() => {
            setOver(null)
            const fn = pendingOrder.current
            pendingOrder.current = null
            if (fn) void withAgent(fn)
          }}
        />
      ) : null}
      {over === 'menu' ? <MenuSheet s={s} t={t} canTrade={canTrade} job={job} close={() => setOver(null)} say={say} funds={(x) => (x === 'deposit' && clearDepositJob(), setOver(x))} /> : null}
    </View>
  )
}

type Trading = ReturnType<typeof useTrading>

// Hyperliquid's own coin pictures (SVG; the image proxy refuses their domain, so they are drawn as SVG here), read
// once per coin for the whole session. kPEPE, kBONK… (1000 units) use the coin's own picture.
const coinSvg = new Map<string, string | null>()
const coinSvgAsked = new Map<string, Promise<string | null>>()
function readCoinSvg(name: string): Promise<string | null> {
  let p = coinSvgAsked.get(name)
  if (!p) {
    p = fetch(`https://app.hyperliquid.xyz/coins/${encodeURIComponent(name)}.svg`)
      .then((r) => (r.ok && (r.headers.get('content-type') || '').includes('svg') ? r.text() : null))
      .catch(() => null)
      .then((x) => (coinSvg.set(name, x), x))
    coinSvgAsked.set(name, p)
  }
  return p
}

/** A market's picture: the app's own logo when it has one, else Hyperliquid's, else the first letter. */
const CoinIcon = memo(function CoinIcon({ coin, size: base }: { coin: string; size: number }) {
  const own = hasLogo(coin)
  const name = /^k[A-Z]/.test(coin) ? coin.slice(1) : coin
  const [xml, setXml] = useState<string | null | undefined>(coinSvg.get(name))
  const [broken, setBroken] = useState(false)
  useEffect(() => {
    if (own) return
    let live = true
    setBroken(false)
    setXml(coinSvg.get(name))
    if (!coinSvg.has(name)) void readCoinSvg(name).then((x) => live && setXml(x))
    return () => void (live = false)
  }, [name, own])
  if (own) return <TokenIcon symbol={coin} size={base} badge={false} />
  const size = sc(base)
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
      {xml && !broken ? (
        xml.includes('<style') ? (
          // pictures styled with CSS classes (AAVE…): the plain renderer would draw them black
          <SvgCss xml={xml} width={size} height={size} onError={() => setBroken(true)} />
        ) : (
          <SvgXml xml={xml} width={size} height={size} onError={() => setBroken(true)} />
        )
      ) : (
        <T w="s" style={{ color: C.text2, fontSize: Math.round(size * 0.42) }}>
          {name.slice(0, 1)}
        </T>
      )}
    </View>
  )
})

function TopBar({ t, m, canDeposit, deposit, openMarkets, openMenu, back }: { t: Trading; m?: MarketRow; canDeposit: boolean; deposit: () => void; openMarkets: () => void; openMenu: () => void; back: () => void }) {
  const a = t.k.account
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: PAD - 8, height: 52 }}>
      <Pressable onPress={back} hitSlop={10} style={{ width: 36, height: 40, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="back" size={22} color={C.text2} />
      </Pressable>
      <Pressable onPress={openMarkets} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 7, height: 38, paddingLeft: 6, paddingRight: 11, borderRadius: 19, backgroundColor: C.well, borderWidth: 1, borderColor: C.wellLine }, pressed && { opacity: 0.8 }]}>
        <CoinIcon coin={t.k.coin} size={24} />
        <T w="s" style={{ fontSize: 16 }}>
          {t.k.coin}-USD
        </T>
        <Icon name="down" size={13} color={C.text2} weight="bold" />
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        <T style={{ fontSize: 11, color: C.text3 }} numberOfLines={1}>
          Account <T w="m" style={{ fontSize: 12, color: C.text }}>{a ? usdCents(a.accountValue) : '…'}</T>
        </T>
        <T style={{ fontSize: 11, color: C.text3 }} numberOfLines={1}>
          Available <T w="m" style={{ fontSize: 12, color: C.text2 }}>{a ? usdCents(a.withdrawable) : '…'}</T>
        </T>
      </View>
      <Updating on={t.updating} />
      {canDeposit ? (
        <Pressable onPress={deposit} hitSlop={8} style={{ width: 30, height: 30, borderRadius: 15, borderWidth: 1, borderColor: C.line2, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="plus" size={14} color={C.text2} weight="bold" />
        </Pressable>
      ) : null}
      <Pressable onPress={openMenu} hitSlop={10} style={{ width: 36, height: 40, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="dots" size={22} color={C.text2} />
      </Pressable>
    </View>
  )
}

/** The last price (the market's last print, else the mid) coloured by its last move, and the market's numbers. */
function Stats({ t, m }: { t: Trading; m?: MarketRow }) {
  const prints = useFeed(t.trades, 250)
  const lastPx = prints[0]?.coin === t.k.coin ? prints[0].px : m?.midPx || m?.markPx
  const prev = useRef<{ px?: number; up: boolean; coin: string }>({ up: (m?.change24h || 0) >= 0, coin: t.k.coin })
  if (prev.current.coin !== t.k.coin) prev.current = { up: (m?.change24h || 0) >= 0, coin: t.k.coin }
  if (lastPx && prev.current.px && lastPx !== prev.current.px) prev.current.up = lastPx > prev.current.px
  prev.current.px = lastPx
  const range = dayRange(t.day, Date.now(), INTERVAL_MS['15m'], lastPx)
  const cell = (k: string, v: string, color?: string) => (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 6 }}>
      <T style={{ fontSize: 11, color: C.text3 }}>{k}</T>
      <T w="m" style={{ fontSize: 11, color: color || C.text2 }} numberOfLines={1}>
        {v}
      </T>
    </View>
  )
  return (
    <View style={{ flexDirection: 'row', gap: 14, paddingTop: 2 }}>
      <View style={{ flex: 1.1 }}>
        <T w="b" style={{ fontSize: 27, letterSpacing: -0.6, color: !lastPx ? C.text : prev.current.up ? C.pos : C.neg }} numberOfLines={1} adjustsFontSizeToFit>
          {px(lastPx)}
        </T>
        <T style={{ fontSize: 12.5, color: tone(m?.change24h) }}>
          {pct(m?.change24h)} <T style={{ fontSize: 12, color: C.text3 }}>mark {px(m?.markPx)}</T>
        </T>
        <T style={{ fontSize: 11, color: C.text3 }}>index {px(m?.oraclePx)}</T>
      </View>
      <View style={{ flex: 1, gap: 3, justifyContent: 'center' }}>
        {cell('24h high', px(range.high))}
        {cell('24h low', px(range.low))}
        {cell('24h volume', '$' + compact(m?.dayNtlVlm))}
        {cell('OI', m?.openInterest !== undefined ? '$' + compact(m.openInterest * (m.markPx || 0)) : '—')}
        <Funding rate={m?.funding} />
      </View>
    </View>
  )
}
/** Funding (hourly rate) and the time to the next payment, ticking on its own. */
function Funding({ rate }: { rate?: number }) {
  const now = useNow(1000)
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 6 }}>
      <T style={{ fontSize: 11, color: C.text3 }}>Funding</T>
      <T w="m" style={{ fontSize: 11, color: rate === undefined ? C.text2 : rate >= 0 ? C.pos : C.neg }} numberOfLines={1}>
        {rate === undefined ? '—' : `${(rate * 100).toFixed(4)}%`} <T style={{ fontSize: 11, color: C.text3 }}>{countdown(nextFunding(now) - now)}</T>
      </T>
    </View>
  )
}

const INTERVALS: [Interval, string][] = [
  ['1m', '1m'],
  ['5m', '5m'],
  ['15m', '15m'],
  ['1h', '1h'],
  ['4h', '4h'],
  ['1d', '1D'],
  ['1w', '1W']
]
const NEXT_IND: Record<Indicator, Indicator> = { off: 'ma', ma: 'ema', ema: 'off' }

/** Lines on the chart: the position's entry and liquidation, its TP / SL, the resting limit orders of the market. */
function useLines(t: Trading, position?: HlPosition): ChartLine[] {
  const out: ChartLine[] = []
  if (position) {
    out.push({ px: position.entryPx, label: 'Entry', color: C.text })
    if (position.liquidationPx) out.push({ px: position.liquidationPx, label: 'Liq.', color: C.warn })
  }
  for (const o of t.k.orders)
    if (o.coin === t.k.coin) {
      if (o.isTrigger && o.triggerPx) out.push({ px: o.triggerPx, label: o.tpsl === 'tp' ? 'TP' : 'SL', color: o.tpsl === 'tp' ? C.pos : C.neg })
      else if (!o.isTrigger) out.push({ px: o.limitPx, label: o.isBuy ? 'Buy limit' : 'Sell limit', color: o.isBuy ? C.pos : C.neg })
    }
  const key = out.map((l) => l.label + l.px).join('|')
  return useMemo(() => out, [key])
}

function ChartTools({ t, full, onFull }: { t: Trading; full?: boolean; onFull?: () => void }) {
  const ind = t.k.indicator || 'off'
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
      {INTERVALS.map(([i, label]) => (
        <Pressable key={i} onPress={() => t.patch({ interval: i })} hitSlop={4} style={{ paddingHorizontal: 7, height: 26, justifyContent: 'center', borderRadius: 8, backgroundColor: i === t.k.interval ? C.raise2 : 'transparent' }}>
          <T w="m" style={{ fontSize: 12, color: i === t.k.interval ? C.text : C.text3 }}>
            {label}
          </T>
        </Pressable>
      ))}
      <View style={{ flex: 1 }} />
      <Pressable onPress={() => t.patch({ indicator: NEXT_IND[ind] })} hitSlop={6} style={{ paddingHorizontal: 7, height: 26, justifyContent: 'center', borderRadius: 8, borderWidth: 1, borderColor: ind === 'off' ? C.line2 : MA_COLORS[0] }}>
        <T w="m" style={{ fontSize: 11.5, color: ind === 'off' ? C.text3 : MA_COLORS[0] }}>
          {ind === 'ema' ? 'EMA' : 'MA'}
        </T>
      </Pressable>
      {onFull ? (
        <Pressable onPress={onFull} hitSlop={8} style={{ width: 30, height: 26, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={full ? 'x' : 'expand'} size={18} color={C.text2} />
        </Pressable>
      ) : null}
    </View>
  )
}

function Window(p: { s: Store; t: Trading; m?: MarketRow; position?: HlPosition; canTrade: boolean; withAgent: WithAgent; say: Say; msg: { text: string; level: 'ok' | 'block' } | null; openFull: () => void; pick: (px: number) => void }) {
  const { t, m } = p
  const kb = useKeyboardInset()
  const { height: screenH } = useWindowDimensions()
  const [pane, setPane] = useState<'chart' | 'book' | 'trades'>('chart')
  const [tab, setTab] = useState<'pos' | 'ord' | 'fills'>('pos')
  const [lock, setLock] = useState(false)
  const a = t.k.account
  const counts = { pos: a?.positions.length || 0, ord: t.k.orders.length }
  const [chartH, setChartH] = useState<number | null>(null)
  const paneH = chartH ?? Math.max(260, Math.round(screenH * 0.46))
  const lines = useLines(t, p.position)
  const pick = useCallback((x: number) => p.pick(x), [])
  return (
    <ScrollView style={{ flex: 1 }} scrollEnabled={!lock} contentContainerStyle={{ paddingHorizontal: PAD - 6, paddingBottom: 20 + kb, gap: 10 }} keyboardShouldPersistTaps="handled">
      <Stats t={t} m={m} />
      {t.error && !a ? <Note level="block" text={t.error} /> : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, borderBottomWidth: 1, borderColor: C.line }}>
        {(
          [
            ['chart', 'Chart'],
            ['book', 'Order book'],
            ['trades', 'Trades']
          ] as const
        ).map(([v, label]) => (
          <Pressable key={v} onPress={() => setPane(v)} hitSlop={6} style={{ paddingVertical: 8, borderBottomWidth: 2, borderColor: pane === v ? C.text : 'transparent', marginBottom: -1 }}>
            <T w="s" style={{ fontSize: 14, color: pane === v ? C.text : C.text3 }}>
              {label}
            </T>
          </Pressable>
        ))}
      </View>
      {pane === 'chart' ? (
        <View style={{ gap: 4 }}>
          <ChartTools t={t} onFull={p.openFull} />
          <Chart candles={t.candles} interval={t.k.interval} height={paneH} lines={lines} indicator={t.k.indicator || 'off'} resetKey={t.k.coin + t.k.interval} onNeedOlder={t.loadOlder} onLock={setLock} />
          <SizeHandle height={paneH} min={160} max={Math.round(screenH * 0.72)} onChange={setChartH} onLock={setLock} />
        </View>
      ) : pane === 'book' ? (
        <BookPane coin={t.k.coin} sock={t.sock} height={paneH + 30} pick={pick} />
      ) : (
        <TradesPane feed={t.trades} coin={t.k.coin} height={paneH + 30} />
      )}
      {p.msg ? <Note level={p.msg.level} text={p.msg.text} /> : null}
      <Segments value={tab} onChange={setTab} options={[['pos', `Positions${counts.pos ? ' ' + counts.pos : ''}`], ['ord', `Orders${counts.ord ? ' ' + counts.ord : ''}`], ['fills', 'History']]} />
      {tab === 'pos' ? <Positions {...p} /> : tab === 'ord' ? <Orders {...p} /> : <Fills fills={t.k.fills} />}
      {!p.canTrade ? <Dim>View only</Dim> : null}
    </ScrollView>
  )
}

/** The grip under the chart: drag it up to make the chart shorter, down to make it taller. */
function SizeHandle({ height, min, max, onChange, onLock }: { height: number; min: number; max: number; onChange: (h: number) => void; onLock: (on: boolean) => void }) {
  const live = useRef({ height, min, max, onChange, onLock, start: height })
  live.current = { ...live.current, height, min, max, onChange, onLock }
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          live.current.start = live.current.height
          live.current.onLock(true)
        },
        onPanResponderMove: (_e, gs) => {
          const l = live.current
          l.onChange(Math.round(Math.max(l.min, Math.min(l.max, l.start + gs.dy))))
        },
        onPanResponderRelease: () => live.current.onLock(false),
        onPanResponderTerminate: () => live.current.onLock(false)
      }),
    []
  )
  return (
    <View {...pan.panHandlers} hitSlop={{ top: 8, bottom: 8 }} style={{ height: 18, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ width: 44, height: 4, borderRadius: 2, backgroundColor: C.line2 }} />
    </View>
  )
}

/** The chart over the whole screen (portrait): the market and its price on top, the timeframes, the chart. */
function FullChart({ t, m, position, close }: { t: Trading; m?: MarketRow; position?: HlPosition; close: () => void }) {
  const { height } = useWindowDimensions()
  const lines = useLines(t, position)
  return (
    <Modal visible animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <Backdrop>
        <View style={{ flex: 1, paddingTop: 40, paddingHorizontal: 10, gap: 6 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4 }}>
            <CoinIcon coin={t.k.coin} size={24} />
            <T w="s" style={{ fontSize: 16 }}>
              {t.k.coin}-USD
            </T>
            <T w="s" style={{ fontSize: 16, color: tone(m?.change24h) }}>
              {px(m?.midPx || m?.markPx)}
            </T>
            <T style={{ fontSize: 12.5, color: tone(m?.change24h) }}>{pct(m?.change24h)}</T>
          </View>
          <ChartTools t={t} full onFull={close} />
          <Chart candles={t.candles} interval={t.k.interval} height={Math.max(300, height - 130)} lines={lines} indicator={t.k.indicator || 'off'} resetKey={t.k.coin + t.k.interval} onNeedOlder={t.loadOlder} />
        </View>
      </Backdrop>
    </Modal>
  )
}

/** Always at the bottom: the two big buttons that open the order ticket (and a line while a deposit runs). */
function BottomBar({ job, canTrade, picked, clearPicked, open }: { job: DepositJob | null; canTrade: boolean; picked: number | null; clearPicked: () => void; open: (side: 'long' | 'short') => void }) {
  return (
    <View style={{ paddingHorizontal: PAD - 6, paddingTop: 8, paddingBottom: 22, gap: 8, borderTopWidth: 1, borderColor: C.line, backgroundColor: C.bg }}>
      {job || picked ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <T style={{ flex: 1, fontSize: 12, color: C.text3 }} numberOfLines={1}>
            {job ? `${job.phase === 'fail' ? '✕' : job.phase === 'done' ? '✓' : '⋯'} ${job.text}` : ''}
          </T>
          {picked ? (
            <Pressable onPress={clearPicked} hitSlop={6} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, height: 24, paddingHorizontal: 9, borderRadius: 12, backgroundColor: C.raise2 }}>
              <T w="m" style={{ fontSize: 11.5 }}>Limit {px(picked)}</T>
              <Icon name="x" size={11} color={C.text2} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <SideButton title="Long" color={C.pos} disabled={!canTrade} onPress={() => open('long')} />
        <SideButton title="Short" color={C.neg} disabled={!canTrade} onPress={() => open('short')} />
      </View>
    </View>
  )
}
function SideButton({ title, color, disabled, onPress }: { title: string; color: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={({ pressed }) => [{ flex: 1, height: sc(48), borderRadius: 14, backgroundColor: color, alignItems: 'center', justifyContent: 'center' }, disabled && { opacity: 0.35 }, pressed && { opacity: 0.8 }]}>
      <T w="b" style={{ color: C.ink, fontSize: 16 }}>
        {title}
      </T>
    </Pressable>
  )
}

/* ---------------- small controls ---------------- */
function Segments<V extends string>({ value, onChange, options, colors }: { value: V; onChange: (v: V) => void; options: [V, string][]; colors?: Partial<Record<V, string>> }) {
  return (
    <View style={{ flexDirection: 'row', padding: 3, borderRadius: 14, backgroundColor: C.well, borderWidth: 1, borderColor: C.wellLine }}>
      {options.map(([v, label]) => {
        const on = v === value
        return (
          <Pressable key={v} onPress={() => onChange(v)} style={{ flex: 1, height: sc(34), borderRadius: 11, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', backgroundColor: on && !colors?.[v] ? C.raise2 : 'transparent' }}>
            {on && colors?.[v] ? <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: colors[v], opacity: 0.18 }} /> : null}
            <T w="s" style={{ fontSize: 13.5, color: on ? colors?.[v] || C.text : C.text3 }}>
              {label}
            </T>
          </Pressable>
        )
      })}
    </View>
  )
}

/** Leverage: a metal knob on a track, whole steps from 1 to `max`. */
function Slider({ value, max, onChange }: { value: number; max: number; onChange: (v: number) => void }) {
  const [w, setW] = useState(0)
  const ref = useRef({ w: 0, max, onChange, start: 0 })
  ref.current.w = w
  ref.current.max = max
  ref.current.onChange = onChange
  const at = (x: number) => {
    const r = ref.current
    if (!r.w) return
    const f = Math.min(1, Math.max(0, x / r.w))
    r.onChange(Math.max(1, Math.round(1 + f * (r.max - 1))))
  }
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => ((ref.current.start = e.nativeEvent.locationX), at(e.nativeEvent.locationX)),
        onPanResponderMove: (_e, g) => at(ref.current.start + g.dx)
      }),
    []
  )
  const f = max > 1 ? (value - 1) / (max - 1) : 0
  const K = 22
  return (
    <View style={{ height: 30, justifyContent: 'center' }} onLayout={(e) => setW(e.nativeEvent.layout.width)} {...pan.panHandlers}>
      <View style={{ height: 4, borderRadius: 2, backgroundColor: C.raise2 }} />
      <View style={{ position: 'absolute', left: 0, width: f * w, height: 4, borderRadius: 2, backgroundColor: C.text2 }} />
      {w ? (
        <View pointerEvents="none" style={{ position: 'absolute', left: Math.min(w - K, Math.max(0, f * w - K / 2)), width: K, height: K, borderRadius: K / 2, overflow: 'hidden' }}>
          <Metal r={K / 2} w={K} h={K} />
        </View>
      ) : null}
    </View>
  )
}

function Field({ value, onChange, placeholder, unit, right, small }: { value: string; onChange: (v: string) => void; placeholder: string; unit?: string; right?: React.ReactNode; small?: boolean }) {
  return (
    <View style={[st.well, { flexDirection: 'row', alignItems: 'center', gap: 8, height: sc(small ? 40 : 46), borderRadius: 14, paddingHorizontal: 13 }]}>
      <TextInput value={value} onChangeText={(x) => onChange(clean(x))} placeholder={placeholder} placeholderTextColor={C.text3} keyboardType="decimal-pad" selectionColor="rgba(215,25,33,0.35)" cursorColor={C.text} style={{ flex: 1, padding: 0, color: C.text, fontSize: sc(small ? 14.5 : 16), fontFamily: F.m }} />
      {unit ? <T style={{ color: C.text3, fontSize: 13 }}>{unit}</T> : null}
      {right}
    </View>
  )
}
const Line2 = ({ k, v, color }: { k: string; v: string; color?: string }) => (
  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
    <Dim>{k}</Dim>
    <T w="m" style={{ fontSize: 13, color: color || C.text2 }}>
      {v}
    </T>
  </View>
)
/** A second tap within 3 s confirms: the armed key, and the setter. */
function useArm(): [string, (k: string) => void] {
  const [arm, setArm] = useState('')
  useEffect(() => {
    if (!arm) return
    const id = setTimeout(() => setArm(''), 3000)
    return () => clearTimeout(id)
  }, [arm])
  return [arm, setArm]
}

/* ---------------- order ticket ---------------- */
function OrderPanel({ t, m, position, withAgent, say, side0, limit0, done }: { t: Trading; m: MarketRow; position?: HlPosition; withAgent: WithAgent; say: Say; side0: 'long' | 'short'; limit0?: number; done: () => void }) {
  const [side, setSide] = useState<'long' | 'short'>(side0)
  const [kind, setKind] = useState<'market' | 'limit'>(limit0 ? 'limit' : 'market')
  const [limit, setLimit] = useState(limit0 ? String(limit0) : '')
  const [margin, setMargin] = useState('')
  const [lev, setLev] = useState(Math.min(10, m.maxLeverage))
  const [cross, setCross] = useState(!m.onlyIsolated)
  const [tpsl, setTpsl] = useState(false)
  const [tp, setTp] = useState('')
  const [sl, setSl] = useState('')
  const [busy, setBusy] = useState(false)
  // the leverage this market is set to on Hyperliquid (or the position's) is where the slider starts
  const seeded = useRef(false)
  useEffect(() => {
    const l = position?.leverage || t.asset?.leverage
    if (!l || seeded.current) return
    seeded.current = true
    setLev(Math.min(m.maxLeverage, Math.max(1, l.value)))
    setCross(l.type === 'cross' && !m.onlyIsolated)
  }, [t.asset, position])
  const a = t.k.account
  const isBuy = side === 'long'
  const forMarket = t.asset ? (isBuy ? t.asset.availableBuy : t.asset.availableSell) : 0
  const available = a && !a.positions.length ? Math.max(forMarket, a.withdrawable) : t.asset ? forMarket : a?.withdrawable || 0
  const rate = kind === 'market' ? t.fees.takerRate : t.fees.makerRate
  const plan = planOrder(
    m,
    { accountValue: a?.accountValue || 0, available, maintenanceUsed: a ? a.positions.reduce((n, p) => n + Math.abs(p.positionValue) * maintenanceOf(p.maxLeverage), 0) : 0, position: position ? { szi: position.szi, entryPx: position.entryPx } : undefined, takerRate: t.fees.takerRate, makerRate: t.fees.makerRate },
    { isBuy, kind, marginUsd: num(margin) || 0, leverage: lev, cross, limitPx: num(limit) || undefined, tp: tpsl ? num(tp) || undefined : undefined, sl: tpsl ? num(sl) || undefined : undefined }
  )
  const share = (f: number) => setMargin(String(Math.floor(((available * f) / (1 + lev * rate)) * 100) / 100))
  const color = isBuy ? C.pos : C.neg
  const place = () =>
    withAgent(async () => {
      if (!plan.ok || !plan.action) return
      setBusy(true)
      try {
        const cur = position?.leverage || t.asset?.leverage
        if (!cur || cur.value !== lev || (cur.type === 'cross') !== cross) await setLeverage(t.user, m.asset, cross, lev)
        const r = await trade(t.user, plan.action)
        const first: any = r.statuses[0]
        say(first?.filled ? `Filled: ${sz(Number(first.filled.totalSz))} ${m.name} at ${px(Number(first.filled.avgPx))}` : first?.resting ? 'Order placed' : 'Sent')
        setMargin('')
        setTp('')
        setSl('')
        void t.reloadAccount()
        void t.reloadOrders()
        void t.reloadAsset(m.name)
        done()
      } finally {
        setBusy(false)
      }
    })
  return (
    <View style={{ gap: 10 }}>
      <Segments value={side} onChange={setSide} options={[['long', 'Long'], ['short', 'Short']]} colors={{ long: C.pos, short: C.neg }} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View style={{ flex: 1 }}>
          <Segments value={kind} onChange={setKind} options={[['market', 'Market'], ['limit', 'Limit']]} />
        </View>
        <Pressable onPress={() => !m.onlyIsolated && setCross(!cross)} style={{ height: sc(40), paddingHorizontal: 12, borderRadius: 14, borderWidth: 1, borderColor: C.line2, justifyContent: 'center' }}>
          <T w="s" style={{ fontSize: 13, color: C.text2 }}>
            {cross ? 'Cross' : 'Isolated'}
          </T>
        </Pressable>
      </View>
      {kind === 'limit' ? <Field value={limit} onChange={setLimit} placeholder={`Price · ${px(m.midPx || m.markPx)}`} unit="USD" /> : null}
      <Field value={margin} onChange={setMargin} placeholder="Margin" unit="USDC" />
      <View style={{ flexDirection: 'row', gap: 6 }}>
        {[0.25, 0.5, 0.75, 1].map((f) => (
          <Pressable key={f} onPress={() => share(f)} style={({ pressed }) => [{ flex: 1, height: 30, borderRadius: 10, backgroundColor: C.raise, alignItems: 'center', justifyContent: 'center' }, pressed && { opacity: 0.7 }]}>
            <T w="m" style={{ fontSize: 12.5, color: C.text2 }}>
              {f === 1 ? 'Max' : `${f * 100}%`}
            </T>
          </Pressable>
        ))}
      </View>
      <Dim style={{ fontSize: 12 }}>Available {usdCents(available)}</Dim>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ flex: 1 }}>
          <Slider value={lev} max={m.maxLeverage} onChange={setLev} />
        </View>
        <T w="s" style={{ width: 44, textAlign: 'right', fontSize: 15 }}>
          {lev}×
        </T>
      </View>
      <Pressable onPress={() => setTpsl(!tpsl)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ width: 18, height: 18, borderRadius: 5, borderWidth: 1, borderColor: tpsl ? C.text : C.line2, alignItems: 'center', justifyContent: 'center' }}>{tpsl ? <Icon name="check" size={12} color={C.text} weight="bold" /> : null}</View>
        <T w="m" style={{ fontSize: 13.5, color: C.text2 }}>
          TP / SL
        </T>
      </Pressable>
      {tpsl ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Field value={tp} onChange={setTp} placeholder="TP" />
          </View>
          <View style={{ flex: 1 }}>
            <Field value={sl} onChange={setSl} placeholder="SL" />
          </View>
        </View>
      ) : null}
      <View style={{ gap: 4 }}>
        <Line2 k="Position" v={plan.sz ? `${sz(plan.sz)} ${m.name} · ${usdCents(plan.notional)}` : '—'} />
        <Line2 k="Liq. price" v={plan.sz ? (plan.liqPx ? px(plan.liqPx) : 'none') : '—'} color={plan.liqPx ? C.warn : undefined} />
        <Line2 k="Fee" v={plan.sz ? usdCents(plan.fee) : '—'} />
      </View>
      <BigButton title={busy ? '…' : plan.ok ? `${isBuy ? 'Long' : 'Short'} ${m.name}` : plan.problem || '—'} color={color} disabled={!plan.ok || busy} onPress={() => void place()} />
    </View>
  )
}

/** The order button: brushed metal with the side's colour as a thin edge and its label. */
function BigButton({ title, color, disabled, onPress }: { title: string; color: string; disabled?: boolean; onPress: () => void }) {
  const h = sc(52)
  return (
    <Pressable onPress={onPress} disabled={disabled} style={({ pressed }) => [st.btn, { height: h, borderRadius: h / 2 }, disabled && { opacity: 0.4 }, pressed && { opacity: 0.85 }]}>
      <Metal r={h / 2} />
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: disabled ? C.text3 : color }} />
      <T w="s" style={{ color: C.ink, fontSize: 16 }}>
        {title}
      </T>
    </Pressable>
  )
}

/* ---------------- positions, orders, history ---------------- */
function Positions({ t, withAgent, say, canTrade }: { t: Trading; withAgent: WithAgent; say: Say; canTrade: boolean }) {
  const list = t.k.account?.positions || []
  const marks = useFeed(t.marks, 500)
  const [arm, setArm] = useArm()
  const [edit, setEdit] = useState('')
  if (!list.length) return <Dim style={{ paddingVertical: 8 }}>No positions</Dim>
  const closeAll = () =>
    withAgent(async () => {
      setArm('')
      const action = closeAllAction(t.k.markets, list)
      if (!action) return
      const r = await trade(t.user, action)
      const filled = r.statuses.filter((x: any) => x?.filled).length
      say(filled === list.length ? 'All positions closed' : `Closed ${filled} of ${list.length}`, filled === list.length ? 'ok' : 'block')
      void t.reloadAccount()
    })
  return (
    <View>
      {canTrade ? (
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', paddingTop: 2 }}>
          <Pressable onPress={() => (arm === '*' ? void closeAll() : setArm('*'))} hitSlop={8} style={{ height: 28, paddingHorizontal: 12, borderRadius: 14, borderWidth: 1, borderColor: arm === '*' ? C.neg : C.negLine, justifyContent: 'center', backgroundColor: arm === '*' ? C.negBg : 'transparent' }}>
            <T w="s" style={{ fontSize: 12.5, color: C.neg }}>
              {arm === '*' ? 'Confirm close all' : 'Close all'}
            </T>
          </Pressable>
        </View>
      ) : null}
      {list.map((p, i) => {
        const m = t.k.markets.find((x) => x.name === p.coin)
        const mark = marks[p.coin] || (p.coin === t.k.coin ? m?.markPx : undefined)
        const { upnl, roe } = livePnl(p, mark)
        const long = p.szi > 0
        const tpsl = t.k.orders.filter((o) => o.coin === p.coin && o.isTrigger && o.reduceOnly)
        const tp = tpsl.find((o) => o.tpsl === 'tp')?.triggerPx
        const sl = tpsl.find((o) => o.tpsl === 'sl')?.triggerPx
        const close = () =>
          withAgent(async () => {
            if (!m) return
            setArm('')
            const r = await trade(t.user, closeAction(m, p.szi))
            const f: any = r.statuses[0]
            say(f?.filled ? `Closed at ${px(Number(f.filled.avgPx))}` : 'Sent')
            void t.reloadAccount()
          })
        return (
          <View key={p.coin} style={[{ paddingVertical: 12, gap: 10 }, i > 0 && { borderTopWidth: 1, borderColor: C.line }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <CoinIcon coin={p.coin} size={22} />
              <T w="s" style={{ fontSize: 15.5 }}>
                {p.coin}
              </T>
              <View style={{ paddingHorizontal: 6, height: 20, borderRadius: 5, justifyContent: 'center', backgroundColor: long ? 'rgba(19,138,74,0.1)' : C.negBg }}>
                <T w="s" style={{ fontSize: 11.5, color: long ? C.pos : C.neg }}>
                  {long ? 'Long' : 'Short'} {p.leverage.value}×
                </T>
              </View>
              <T style={{ fontSize: 11.5, color: C.text3 }}>{p.leverage.type === 'cross' ? 'cross' : 'isolated'}</T>
              <View style={{ flex: 1 }} />
              <T w="s" style={{ fontSize: 15.5, color: tone(upnl) }}>
                {signed(upnl)} <T w="m" style={{ fontSize: 12.5, color: tone(upnl) }}>{pct(roe, 1)}</T>
              </T>
            </View>
            <View style={{ flexDirection: 'row' }}>
              <Cell k={`Size, ${p.coin}`} v={sz(Math.abs(p.szi))} />
              <Cell k="Entry" v={px(p.entryPx)} mid />
              <Cell k="Mark" v={px(mark)} end />
            </View>
            <View style={{ flexDirection: 'row' }}>
              <Cell k="Margin" v={usdCents(p.marginUsed)} />
              <Cell k="Liq." v={px(p.liquidationPx)} color={C.warn} mid />
              <Cell
                k="TP / SL"
                end
                v={
                  <T style={{ fontSize: 13 }}>
                    <T style={{ fontSize: 13, color: tp ? C.pos : C.text3 }}>{tp ? px(tp) : '—'}</T>
                    <T style={{ fontSize: 13, color: C.text3 }}> / </T>
                    <T style={{ fontSize: 13, color: sl ? C.neg : C.text3 }}>{sl ? px(sl) : '—'}</T>
                  </T>
                }
              />
            </View>
            {canTrade ? (
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Chip title="TP / SL" active={edit === p.coin} onPress={() => setEdit(edit === p.coin ? '' : p.coin)} />
                <Chip title={arm === p.coin ? 'Confirm close' : 'Close'} danger armed={arm === p.coin} onPress={() => (arm === p.coin ? void close() : setArm(p.coin))} />
              </View>
            ) : null}
            {edit === p.coin && m ? <TpslEditor key={p.coin + tpsl.map((o) => o.oid).join()} p={p} m={m} orders={tpsl} t={t} say={say} run={(fn) => (setEdit(''), void withAgent(fn))} /> : null}
          </View>
        )
      })}
    </View>
  )
}

/** One labelled value of a position: the label small and dim above, the value below. */
function Cell({ k, v, color, mid, end }: { k: string; v: React.ReactNode; color?: string; mid?: boolean; end?: boolean }) {
  return (
    <View style={{ flex: 1, alignItems: end ? 'flex-end' : mid ? 'center' : 'flex-start' }}>
      <T style={{ fontSize: 11.5, color: C.text3 }}>{k}</T>
      {typeof v === 'string' ? <T style={{ fontSize: 13, color: color || C.text, marginTop: 1 }}>{v}</T> : <View style={{ marginTop: 1 }}>{v}</View>}
    </View>
  )
}

/** The half-width buttons under a position, like an exchange's "TP / SL" and "Close". */
function Chip({ title, onPress, danger, armed, active }: { title: string; onPress: () => void; danger?: boolean; armed?: boolean; active?: boolean }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [{ flex: 1, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: armed ? C.negBg : active ? C.line2 : C.raise }, pressed && { opacity: 0.8 }]}>
      <T w="s" style={{ fontSize: 13, color: danger ? C.neg : C.text }}>
        {title}
      </T>
    </Pressable>
  )
}

/** TP / SL of the whole position, in place: the old pair is cancelled first, then the new one is sent. */
function TpslEditor({ p, m, orders, run, t, say }: { p: HlPosition; m: MarketRow; orders: HlOrder[]; run: (fn: () => Promise<void>) => void; t: Trading; say: Say }) {
  const curTp = orders.find((o) => o.tpsl === 'tp')
  const curSl = orders.find((o) => o.tpsl === 'sl')
  const [tp, setTp] = useState(curTp?.triggerPx ? String(curTp.triggerPx) : '')
  const [sl, setSl] = useState(curSl?.triggerPx ? String(curSl.triggerPx) : '')
  const next = positionTpslAction(m, p.szi, num(tp) || undefined, num(sl) || undefined)
  const save = () =>
    run(async () => {
      if (orders.length) await cancelOrders(t.user, orders.map((o) => ({ asset: m.asset, oid: o.oid })))
      if (next.action) await trade(t.user, next.action)
      say('TP/SL saved')
      void t.reloadOrders()
    })
  const clear = () =>
    run(async () => {
      await cancelOrders(t.user, orders.map((o) => ({ asset: m.asset, oid: o.oid })))
      say('TP/SL removed')
      void t.reloadOrders()
    })
  return (
    <View style={{ gap: 8, padding: 10, borderRadius: 14, backgroundColor: C.raise }}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Field small value={tp} onChange={setTp} placeholder="TP" />
        </View>
        <View style={{ flex: 1 }}>
          <Field small value={sl} onChange={setSl} placeholder="SL" />
        </View>
      </View>
      {next.problem && (tp || sl) ? <Dim style={{ fontSize: 12.5 }}>{next.problem}</Dim> : null}
      <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
        {orders.length ? <Btn small title="Remove" onPress={clear} /> : null}
        <Btn small primary title="Save" disabled={!next.action} onPress={save} />
      </View>
    </View>
  )
}

function Orders({ t, withAgent, say, canTrade }: { t: Trading; withAgent: WithAgent; say: Say; canTrade: boolean }) {
  const list = t.k.orders
  const [arm, setArm] = useArm()
  if (!list.length) return <Dim style={{ paddingVertical: 8 }}>No orders</Dim>
  const cancelAll = () =>
    withAgent(async () => {
      setArm('')
      const all = list.map((o) => ({ asset: t.k.markets.find((x) => x.name === o.coin)?.asset, oid: o.oid })).filter((x): x is { asset: number; oid: number } => x.asset !== undefined)
      if (!all.length) return
      await cancelOrders(t.user, all)
      say('Orders cancelled')
      void t.reloadOrders()
    })
  return (
    <View>
      {canTrade && list.length > 1 ? (
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', paddingTop: 2 }}>
          <Pressable onPress={() => (arm === '*' ? void cancelAll() : setArm('*'))} hitSlop={8} style={{ height: 28, paddingHorizontal: 12, borderRadius: 14, borderWidth: 1, borderColor: arm === '*' ? C.text2 : C.line2, justifyContent: 'center' }}>
            <T w="s" style={{ fontSize: 12.5, color: C.text2 }}>
              {arm === '*' ? 'Confirm cancel all' : 'Cancel all'}
            </T>
          </Pressable>
        </View>
      ) : null}
      {list.map((o, i) => {
        const m = t.k.markets.find((x) => x.name === o.coin)
        const cancel = () =>
          withAgent(async () => {
            if (!m) return
            await cancelOrders(t.user, [{ asset: m.asset, oid: o.oid }])
            say('Cancelled')
            void t.reloadOrders()
          })
        return (
          <Row key={o.oid} first={i === 0}>
            <View style={{ flex: 1 }}>
              <T w="s">
                {o.coin} <T style={{ fontSize: 13, color: o.isBuy ? C.pos : C.neg }}>{o.tpsl === 'tp' ? 'TP' : o.tpsl === 'sl' ? 'SL' : o.isBuy ? 'Buy' : 'Sell'}</T>
              </T>
              <Dim>
                {o.isPositionTpsl ? 'whole position' : sz(o.sz)} · {px(o.triggerPx || o.limitPx)}
              </Dim>
            </View>
            <Pressable onPress={() => void cancel()} disabled={!canTrade} hitSlop={10} style={{ width: 34, height: 34, borderRadius: 17, borderWidth: 1, borderColor: C.line2, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="x" size={15} color={C.text2} />
            </Pressable>
          </Row>
        )
      })}
    </View>
  )
}

const DIR: Record<string, string> = { 'Open Long': 'Opened long', 'Close Long': 'Closed long', 'Open Short': 'Opened short', 'Close Short': 'Closed short', 'Long > Short': 'Long to short', 'Short > Long': 'Short to long', 'Liquidated Isolated Long': 'Liquidated', 'Liquidated Cross Long': 'Liquidated', 'Liquidated Isolated Short': 'Liquidated', 'Liquidated Cross Short': 'Liquidated' }
function Fills({ fills }: { fills: HlFill[] }) {
  if (!fills.length) return <Dim style={{ paddingVertical: 8 }}>No trades</Dim>
  return (
    <View>
      {fills.slice(0, 30).map((f, i) => (
        <Row key={f.tid + ':' + i} first={i === 0}>
          <View style={{ flex: 1 }}>
            <T w="s">
              {f.coin} <T style={{ fontSize: 13, color: C.text2 }}>{DIR[f.dir] || f.dir}</T>
            </T>
            <Dim>
              {sz(f.sz)} at {px(f.px)} · {ago(f.time)}
            </Dim>
          </View>
          {f.closedPnl ? <T w="s" style={{ color: tone(f.closedPnl) }}>{signed(f.closedPnl)}</T> : <Dim>−{usdCents(f.fee)}</Dim>}
        </Row>
      ))}
    </View>
  )
}

/* ---------------- sheets ---------------- */
function Sheet({ close, children, title, scroll }: { close: () => void; children: React.ReactNode; title: string; scroll?: boolean }) {
  const kb = useKeyboardInset()
  const { height } = useWindowDimensions()
  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <Pressable style={{ flex: 1, backgroundColor: 'rgba(12,12,12,0.35)' }} onPress={close} />
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: kb, paddingHorizontal: PAD, paddingTop: 16, paddingBottom: 30, gap: 14, borderTopLeftRadius: 24, borderTopRightRadius: 24, backgroundColor: C.bg, borderTopWidth: 1, borderColor: C.line2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <T w="s" style={{ flex: 1, fontSize: 17 }}>
            {title}
          </T>
          <Pressable onPress={close} hitSlop={10}>
            <Icon name="x" size={20} color={C.text2} />
          </Pressable>
        </View>
        {scroll ? (
          <ScrollView style={{ maxHeight: Math.max(240, height * 0.82 - kb) }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 14 }}>
            {children}
          </ScrollView>
        ) : (
          children
        )}
      </View>
    </Modal>
  )
}

/** One market in the picker; drawn again only when its own numbers change. */
const MarketLine = memo(
  function MarketLine({ m, first, pick }: { m: MarketRow; first: boolean; pick: (coin: string) => void }) {
    return (
      <Row first={first} onPress={() => pick(m.name)}>
        <CoinIcon coin={m.name} size={30} />
        <View style={{ flex: 1 }}>
          <T w="s">
            {m.name} <T style={{ fontSize: 12, color: C.text3 }}>{m.maxLeverage}×</T>
          </T>
          <Dim style={{ fontSize: 12 }}>${compact(m.dayNtlVlm)}</Dim>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <T w="m">{px(m.markPx)}</T>
          <T style={{ fontSize: 12.5, color: tone(m.change24h) }}>{pct(m.change24h)}</T>
        </View>
      </Row>
    )
  },
  (a, b) => a.first === b.first && a.m.name === b.m.name && a.m.markPx === b.m.markPx && a.m.change24h === b.m.change24h && a.m.dayNtlVlm === b.m.dayNtlVlm && a.m.maxLeverage === b.m.maxLeverage
)

function MarketSheet({ list, cur, close, pick }: { list: MarketRow[]; cur: string; close: () => void; pick: (coin: string) => void }) {
  const [q, setQ] = useState('')
  const shown = useMemo(() => {
    const f = q.trim().toUpperCase()
    return list.filter((m) => !f || m.name.toUpperCase().includes(f)).sort((a, b) => (b.dayNtlVlm || 0) - (a.dayNtlVlm || 0))
  }, [list, q])
  return (
    <Modal visible animationType="fade" statusBarTranslucent onRequestClose={close}>
      <Backdrop>
        <View style={{ flex: 1, paddingTop: 44, paddingHorizontal: PAD, gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={[st.well, { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: sc(44), borderRadius: 14, paddingHorizontal: 12 }]}>
              <Icon name="search" size={17} color={C.text3} />
              <TextInput value={q} onChangeText={setQ} autoFocus placeholder="Search" placeholderTextColor={C.text3} autoCapitalize="characters" autoCorrect={false} selectionColor="rgba(215,25,33,0.35)" cursorColor={C.text} style={{ flex: 1, padding: 0, color: C.text, fontSize: sc(15.5), fontFamily: F.r }} />
            </View>
            <Pressable onPress={close} hitSlop={10}>
              <Icon name="x" size={22} color={C.text2} />
            </Pressable>
          </View>
          <View style={{ flexDirection: 'row', paddingTop: 4 }}>
            <Dim style={{ flex: 1, fontSize: 12 }}>Market · volume</Dim>
            <Dim style={{ fontSize: 12 }}>Price · 24h</Dim>
          </View>
          {!list.length ? <ActivityIndicator color={C.text3} style={{ marginTop: 30 }} /> : null}
          {/* only the rows in sight are drawn (the list has ~180 markets, each with an SVG picture) */}
          <FlatList
            data={shown}
            keyExtractor={(m) => m.name}
            renderItem={({ item, index }) => <MarketLine m={item} first={index === 0} pick={pick} />}
            initialNumToRender={12}
            maxToRenderPerBatch={10}
            windowSize={7}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: 30 }}
          />
        </View>
      </Backdrop>
    </Modal>
  )
}

function FundsSheet({ s, mode, assets, account, close, done }: { s: Store; mode: 'deposit' | 'withdraw'; assets: Asset[]; account: HlAccount | null; close: () => void; done: (text: string) => void }) {
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const n = num(amount) || 0
  if (mode === 'withdraw') {
    const max = account?.withdrawable || 0
    const problem = !n ? '' : n <= WITHDRAW_FEE ? `Must be over $${WITHDRAW_FEE}` : n > max ? 'More than available' : ''
    const go = async () => {
      setBusy(true)
      setErr('')
      try {
        const a = String(Math.floor(n * 1e6) / 1e6)
        await withdraw(s, a)
        done('Withdrawal to Arbitrum: about 5 minutes')
      } catch (e) {
        setErr(errText(e))
      } finally {
        setBusy(false)
      }
    }
    return (
      <Sheet title="Withdraw" close={close}>
        <Field value={amount} onChange={setAmount} placeholder="0" unit="USDC" right={<Pressable onPress={() => setAmount(String(Math.floor(max * 100) / 100))} hitSlop={8}><T w="s" style={{ fontSize: 13 }}>Max</T></Pressable>} />
        <Dim>
          Available {usdCents(max)} · fee ${WITHDRAW_FEE} · Arbitrum
        </Dim>
        {err ? <Note level="block" text={err} /> : null}
        <Btn primary icon="finger" title={busy ? '…' : problem || 'Withdraw'} disabled={busy || !n || !!problem} onPress={() => void go()} />
      </Sheet>
    )
  }
  const route = n ? routeOf(assets, n) : null
  const from = route?.kind === 'route' ? route.from : null
  const net = from ? (from.chain === 'solana' ? 'Solana' : ({ 1: 'Ethereum', 8453: 'Base', 10: 'Optimism', 137: 'Polygon', 56: 'BNB Chain', 43114: 'Avalanche', 100: 'Gnosis' } as Record<number, string>)[from.chainId!] || 'EVM') : 'Arbitrum'
  const go = async () => {
    setBusy(true)
    setErr('')
    // the sheet closes when the fingerprint is asked: the status line follows the rest
    const off = onDepositJob((j) => j?.phase === 'run' && (off(), done('')))
    try {
      await startDeposit(s, assets, String(Math.floor(n * 1e6) / 1e6))
    } catch (e) {
      off()
      if (!depositJob()) setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet title="Deposit" close={close}>
      <Field value={amount} onChange={setAmount} placeholder="0" unit="USDC" />
      <Dim>{route?.kind === 'none' ? route.reason : n ? `USDC · ${net}` : `min ${MIN_DEPOSIT} USDC`}</Dim>
      {err ? <Note level="block" text={err} /> : null}
      <Btn primary icon="finger" title={busy ? 'Checking…' : 'Deposit'} disabled={busy || !route || route.kind === 'none'} onPress={() => void go()} />
    </Sheet>
  )
}

function EnableSheet({ s, close, done }: { s: Store; close: () => void; done: () => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  return (
    <Sheet title="Trading" close={close}>
      <T style={{ color: C.text2, fontSize: 14.5, lineHeight: 21 }}>Orders go without a fingerprint, withdrawals only with one.</T>
      {err ? <Note level="block" text={err} /> : null}
      <Btn
        primary
        icon="finger"
        title={busy ? '…' : 'Allow'}
        disabled={busy}
        onPress={() => {
          setBusy(true)
          setErr('')
          enableTrading(s).then(done, (e) => setErr(errText(e))).finally(() => setBusy(false))
        }}
      />
    </Sheet>
  )
}

/** The menu: the account, "Deposit" / "Withdraw", the trading key (replace, turn off). */
function MenuSheet({ s, t, canTrade, job, close, say, funds }: { s: Store; t: Trading; canTrade: boolean; job: DepositJob | null; close: () => void; say: Say; funds: (x: 'deposit' | 'withdraw') => void }) {
  const [busy, setBusy] = useState(false)
  const a = t.k.account
  const run = (f: () => Promise<void>, text: string) => {
    setBusy(true)
    f().then(
      () => (close(), say(text)),
      (e) => (close(), errText(e) && say(errText(e), 'block'))
    )
  }
  return (
    <Sheet title="Hyperliquid account" close={close}>
      <View style={{ gap: 4 }}>
        <Line2 k="Value" v={a ? usdCents(a.accountValue) : '…'} />
        <Line2 k="Available to withdraw" v={a ? usdCents(a.withdrawable) : '…'} />
        <Line2 k="Margin in positions" v={a ? usdCents(a.marginUsed) : '…'} />
        {job ? <Line2 k="Deposit" v={job.text} /> : null}
      </View>
      {canTrade ? (
        <>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Btn icon="plus" title="Deposit" disabled={job?.phase === 'run'} onPress={() => funds('deposit')} />
            </View>
            <View style={{ flex: 1 }}>
              <Btn title="Withdraw" disabled={!a || a.withdrawable <= WITHDRAW_FEE} onPress={() => funds('withdraw')} />
            </View>
          </View>
          <Dim style={{ fontSize: 12.5 }}>Trading key</Dim>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Btn small icon="refresh" title="Replace" disabled={busy} onPress={() => run(() => enableTrading(s), 'Key replaced')} />
            </View>
            <View style={{ flex: 1 }}>
              <Btn small danger icon="trash" title="Turn off" disabled={busy} onPress={() => run(() => revokeTrading(s), 'Key turned off')} />
            </View>
          </View>
        </>
      ) : (
        <Dim>View only</Dim>
      )}
    </Sheet>
  )
}
