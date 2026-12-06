// The candle chart of the Perps window: drag to pan through history (older candles load as it nears the left
// edge), pinch to zoom, long-press for a crosshair with the candle's OHLC, volume and time, double-tap back to the
// latest candle (and the price scale back to auto). Drag the price axis up / down to stretch / squeeze the prices,
// the time axis left / right to squeeze / stretch the candles. A volume pane, optional MA / EMA (7, 25, 99), the price axis on the right and the time axis, and
// lines for the position's entry and liquidation, its TP / SL and resting limit orders.
// Smoothness: the view (pan / zoom) lives in a ref and is redrawn at most once a frame; candles, volume and every
// indicator are one SVG path each (about a dozen nodes however many candles); the visible candles are capped at 200.
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, PanResponder, Pressable, StyleSheet, View } from 'react-native'
import Svg, { ClipPath, Defs, G, Line, Path, Rect, Text as SvgText } from 'react-native-svg'
import {
  candlePaths,
  clampView,
  ema,
  followAppend,
  indexAt,
  INTERVAL_MS,
  linePath,
  MA_PERIODS,
  needOlder,
  panView,
  priceRange,
  priceTicks,
  slotX,
  sma,
  START_VIEW,
  timeLabel,
  timeTicks,
  visibleRange,
  volumePaths,
  zoomView,
  type Candle,
  type Interval,
  type View as ChartView
} from '@qwallet/core/hyperliquid'
import { compact, DOWN, pct, px, UP } from './perps-fmt'
import { C, F, T } from './ui'

export interface ChartLine {
  px: number
  /** Entry, Liq., TP, SL, Limit */
  label: string
  color: string
}
export type Indicator = 'off' | 'ma' | 'ema'
export const MA_COLORS = ['#b25e00', '#7b4fa0', '#2f6fb0']

const AXIS = 58
const TIME_H = 18
const GAP = 8
const PAD_Y = 8
const LONG_PRESS = 380
const DOUBLE_TAP = 280

type Mode = 'none' | 'pan' | 'pinch' | 'cross' | 'yaxis' | 'xaxis'
/** The price scale: auto (fits the visible candles) until the price axis is dragged; then stretched by `scale` and
 *  moved by `shift` (a share of the auto range), and a drag on the plot also moves it up and down. */
interface PriceView {
  scale: number
  shift: number
}
const AUTO: PriceView = { scale: 1, shift: 0 }
const isAuto = (v: PriceView) => v.scale === 1 && v.shift === 0

export const Chart = memo(function Chart(p: { candles: Candle[]; interval: Interval; height: number; lines: ChartLine[]; indicator: Indicator; resetKey: string; onNeedOlder: () => void; onLock?: (on: boolean) => void }) {
  const [w, setW] = useState(0)
  const [tick, setTick] = useState(0)
  const [cross, setCross] = useState<{ x: number; y: number } | null>(null)
  const view = useRef<ChartView>(START_VIEW)
  const pv = useRef<PriceView>(AUTO)
  const frame = useRef<number | null>(null)
  const live = useRef(p)
  live.current = p
  const geo = useRef({ pw: 1, priceH: 1, plotH: 1 })

  const redraw = () => {
    if (frame.current !== null) return
    frame.current = requestAnimationFrame(() => {
      frame.current = null
      setTick((x) => x + 1)
    })
  }
  const setView = (v: ChartView) => {
    const total = live.current.candles.length
    view.current = clampView(v, total)
    if (needOlder(view.current, total)) live.current.onNeedOlder()
    redraw()
  }

  // a new market or timeframe starts on the latest candle; a live candle moves the view only when it follows the end
  const seen = useRef({ key: p.resetKey, last: 0 })
  const list = p.candles
  if (seen.current.key !== p.resetKey) {
    seen.current = { key: p.resetKey, last: 0 }
    view.current = START_VIEW
    pv.current = AUTO
  }
  const lastT = list.length ? list[list.length - 1].t : 0
  if (seen.current.last && lastT > seen.current.last) {
    let added = 0
    for (let i = list.length - 1; i >= 0 && list[i].t > seen.current.last; i--) added++
    view.current = followAppend(view.current, added)
  }
  seen.current.last = lastT
  useEffect(() => setCross(null), [p.resetKey])
  useEffect(() => () => void (frame.current !== null && cancelAnimationFrame(frame.current)), [])
  // older candles that arrived while the view still sits at the left edge: ask again
  useEffect(() => {
    if (list.length && needOlder(view.current, list.length)) p.onNeedOlder()
  }, [list.length])

  const lines = useMemo(() => {
    if (p.indicator === 'off' || !list.length) return [] as (number | undefined)[][]
    const closes = list.map((c) => c.c)
    return MA_PERIODS.map((n) => (p.indicator === 'ma' ? sma(closes, n) : ema(closes, n)))
  }, [list, p.indicator])

  const H = p.height
  const g = useMemo(() => {
    const total = list.length
    const pw = Math.max(1, w - AXIS)
    const plotH = H - TIME_H
    const volH = Math.round(plotH * 0.17)
    const priceH = plotH - volH - GAP
    geo.current = { pw, priceH, plotH }
    const v = (view.current = clampView(view.current, total))
    const { first, from, to } = visibleRange(v, total)
    const step = pw / v.count
    const auto = priceRange(list, from, to)
    const half = ((auto.hi - auto.lo) / 2) * pv.current.scale
    const mid = (auto.hi + auto.lo) / 2 + pv.current.shift * (auto.hi - auto.lo)
    const lo = mid - half
    const hi = mid + half
    const y = (x: number) => PAD_Y + (1 - (x - lo) / (hi - lo)) * (priceH - 2 * PAD_Y)
    return {
      pw,
      plotH,
      priceH,
      first,
      from,
      to,
      step,
      lo,
      hi,
      y,
      candles: candlePaths(list, from, to, first, step, y),
      vol: volumePaths(list, from, to, first, step, plotH, volH),
      ma: lines.map((vals) => linePath(vals, from, to, first, step, y)),
      ticks: priceTicks(lo, hi, Math.max(3, Math.round(priceH / 55))),
      times: timeTicks(from, to, v.count, Math.max(2, Math.round(pw / 90)))
    }
  }, [tick, list, w, H, lines])

  const pan = useMemo(() => {
    const s = { mode: 'none' as Mode, start: START_VIEW, pStart: AUTO, dist: 0, focus: 0.5, timer: null as ReturnType<typeof setTimeout> | null, lastTap: 0, downAt: 0, x0: 0, y0: 0, fling: null as number | null, locked: false }
    const lock = (on: boolean) => {
      if (s.locked === on) return
      s.locked = on
      live.current.onLock?.(on)
    }
    const stopTimer = () => (s.timer && clearTimeout(s.timer), (s.timer = null))
    const stopFling = () => (s.fling !== null && cancelAnimationFrame(s.fling), (s.fling = null))
    const touchDist = (t: readonly { pageX: number; pageY: number }[]) => Math.hypot(t[0].pageX - t[1].pageX, t[0].pageY - t[1].pageY)
    const crossAt = (x: number, y: number) => setCross({ x: Math.max(0, Math.min(geo.current.pw - 1, x)), y: Math.max(0, Math.min(H - TIME_H, y)) })
    const end = () => {
      stopTimer()
      s.mode = 'none'
      lock(false)
    }
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // the page may scroll only while the touch has not become a pan, a pinch or the crosshair
      onPanResponderTerminationRequest: () => s.mode === 'none' && isAuto(pv.current),
      onPanResponderGrant: (e) => {
        stopFling()
        const { locationX, locationY } = e.nativeEvent
        s.x0 = locationX
        s.y0 = locationY
        s.downAt = Date.now()
        s.start = view.current
        s.pStart = pv.current
        s.mode = 'none'
        stopTimer()
        // a finger on the price axis stretches the prices (up / down); on the time axis it stretches the candles (left / right)
        if (locationX >= geo.current.pw && locationY <= geo.current.priceH) s.mode = 'yaxis'
        else if (locationY >= geo.current.plotH) s.mode = 'xaxis'
        if (s.mode !== 'none') {
          lock(true)
          setCross(null)
          return
        }
        // a price scale set by hand: the chart owns vertical drags too, so the page must not take them
        if (!isAuto(pv.current)) lock(true)
        s.timer = setTimeout(() => {
          s.timer = null
          if (s.mode !== 'none') return
          s.mode = 'cross'
          lock(true)
          crossAt(s.x0, s.y0)
        }, LONG_PRESS)
      },
      onPanResponderMove: (e, gs) => {
        const touches = e.nativeEvent.touches
        const total = live.current.candles.length
        if (touches.length >= 2) {
          stopTimer()
          if (s.mode !== 'pinch') {
            s.mode = 'pinch'
            s.dist = touchDist(touches) || 1
            s.start = view.current
            // the fingers' midpoint, as a fraction of the plot (page x minus the chart's page x)
            const origin = e.nativeEvent.pageX - e.nativeEvent.locationX
            s.focus = ((touches[0].pageX + touches[1].pageX) / 2 - origin) / geo.current.pw
            lock(true)
          }
          setView(zoomView(s.start, touchDist(touches) / s.dist, s.focus, total))
          return
        }
        if (s.mode === 'pinch') return // one finger lifted: wait for the release
        if (s.mode === 'yaxis') {
          pv.current = { ...s.pStart, scale: Math.max(0.05, Math.min(20, s.pStart.scale * Math.exp(gs.dy / 180))) }
          return redraw()
        }
        if (s.mode === 'xaxis') return setView(zoomView(s.start, Math.exp(gs.dx / 140), 1, total))
        if (s.mode === 'cross') return crossAt(s.x0 + gs.dx, s.y0 + gs.dy)
        if (s.mode === 'none') {
          if (Math.abs(gs.dx) < 6 && Math.abs(gs.dy) < 6) return
          stopTimer()
          // vertical: the page scrolls, unless the price scale is set by hand (then the chart moves up and down too)
          if (Math.abs(gs.dx) <= Math.abs(gs.dy) && isAuto(pv.current)) return
          s.mode = 'pan'
          s.start = view.current
          s.pStart = pv.current
          lock(true)
          setCross(null)
        }
        if (s.mode === 'pan') {
          if (!isAuto(s.pStart)) pv.current = { ...s.pStart, shift: s.pStart.shift + (gs.dy / Math.max(1, geo.current.priceH - 2 * PAD_Y)) * s.pStart.scale }
          setView(panView(s.start, gs.dx, geo.current.pw, total))
        }
      },
      onPanResponderRelease: (_e, gs) => {
        const mode = s.mode
        end()
        if (mode === 'pan' && Math.abs(gs.vx) > 0.15) {
          // a fling keeps going and slows down
          let v = gs.vx * 16
          const stepFling = () => {
            v *= 0.92
            if (Math.abs(v) < 0.6) return void (s.fling = null)
            setView(panView(view.current, v, geo.current.pw, live.current.candles.length))
            s.fling = requestAnimationFrame(stepFling)
          }
          s.fling = requestAnimationFrame(stepFling)
          return
        }
        if ((mode !== 'none' && mode !== 'yaxis' && mode !== 'xaxis') || Math.abs(gs.dx) > 8 || Math.abs(gs.dy) > 8) return
        // a tap: the second one soon after goes back to the latest candle; one tap clears the crosshair
        const now = Date.now()
        if (now - s.lastTap < DOUBLE_TAP) {
          s.lastTap = 0
          setCross(null)
          pv.current = AUTO
          setView(START_VIEW)
        } else {
          s.lastTap = now
          setCross(null)
        }
      },
      onPanResponderTerminate: end
    })
  }, [H])

  if (!list.length || !w)
    return (
      <View style={{ height: H, alignItems: 'center', justifyContent: 'center' }} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
        <ActivityIndicator color={C.text3} />
      </View>
    )

  const { y, pw, priceH, plotH } = g
  const last = list[list.length - 1]
  const lastY = y(last.c)
  const lastUp = last.c >= last.o
  const ms = INTERVAL_MS[p.interval]
  // the crosshair's candle
  const ci = cross ? Math.max(g.from, Math.min(g.to - 1, indexAt(cross.x, g.first, g.step))) : -1
  const cc = ci >= 0 ? list[ci] : undefined
  const cx = cc ? slotX(ci, g.first, g.step) : 0
  const cPrice = cross && cross.y <= priceH ? g.lo + (1 - (cross.y - PAD_Y) / (priceH - 2 * PAD_Y)) * (g.hi - g.lo) : undefined
  const legendAt = cc ? ci : Math.min(list.length - 1, g.to - 1)
  return (
    <View style={{ height: H }} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
      <Svg width={w} height={H}>
        {g.ticks.map((t) => (
          y(t) >= 0 && y(t) <= priceH ? <Line key={'g' + t} x1={0} x2={pw} y1={y(t)} y2={y(t)} stroke={C.line} strokeWidth={1} /> : null
        ))}
        <Line x1={0} x2={w} y1={plotH} y2={plotH} stroke={C.line} strokeWidth={1} />
        <Line x1={pw} x2={pw} y1={0} y2={plotH} stroke={C.line} strokeWidth={1} />
        {g.vol.up ? <Path d={g.vol.up} fill={UP} opacity={0.32} /> : null}
        {g.vol.down ? <Path d={g.vol.down} fill={DOWN} opacity={0.32} /> : null}
        <Defs>
          <ClipPath id="prices">
            <Rect x={0} y={0} width={pw} height={priceH} />
          </ClipPath>
        </Defs>
        <G clipPath="url(#prices)">
          {g.candles.upWick ? <Path d={g.candles.upWick} stroke={UP} strokeWidth={1} /> : null}
          {g.candles.downWick ? <Path d={g.candles.downWick} stroke={DOWN} strokeWidth={1} /> : null}
          {g.candles.upBody ? <Path d={g.candles.upBody} fill={UP} /> : null}
          {g.candles.downBody ? <Path d={g.candles.downBody} fill={DOWN} /> : null}
          {g.ma.map((d, i) => (d ? <Path key={'ma' + i} d={d} stroke={MA_COLORS[i]} strokeWidth={1.2} fill="none" /> : null))}
        </G>
        {g.ticks.map((t) => (y(t) > 8 && y(t) < priceH - 4 ? <SvgText key={'t' + t} x={pw + 6} y={y(t) + 3.5} fontSize={10} fontFamily={F.r} fill={C.text3}>{px(t)}</SvgText> : null))}
        {g.times.map((i) => {
          const x = slotX(i, g.first, g.step)
          const t = list[i]?.t
          return t && x > 18 && x < pw - 18 ? (
            <SvgText key={'x' + i} x={x} y={H - 5} fontSize={10} fontFamily={F.r} fill={C.text3} textAnchor="middle">
              {timeLabel(t, ms)}
            </SvgText>
          ) : null
        })}
        {p.lines.map((l, i) => {
          const ly = y(l.px)
          const inside = ly >= 0 && ly <= priceH
          const yy = Math.max(7, Math.min(priceH - 7, ly))
          return (
            <PriceTag key={'l' + i} y={yy} x={pw} w={w} text={`${l.label}${inside ? '' : ly < 0 ? ' ▲' : ' ▼'}`} value={px(l.px)} color={l.color} line={inside} />
          )
        })}
        {lastY >= 0 && lastY <= priceH ? (
          <>
            <Line x1={0} x2={pw} y1={lastY} y2={lastY} stroke={lastUp ? UP : DOWN} strokeWidth={1} strokeDasharray="2 3" opacity={0.8} />
            <Rect x={pw + 1} y={lastY - 8} width={AXIS - 2} height={16} rx={3} fill={lastUp ? UP : DOWN} />
            <SvgText x={pw + AXIS / 2} y={lastY + 3.5} fontSize={10} fontFamily={F.m} fill={C.ink} textAnchor="middle">
              {px(last.c)}
            </SvgText>
          </>
        ) : null}
        {cross && cc ? (
          <>
            <Line x1={cx} x2={cx} y1={0} y2={plotH} stroke={C.text2} strokeWidth={0.8} strokeDasharray="3 3" />
            {cPrice !== undefined ? <Line x1={0} x2={pw} y1={cross.y} y2={cross.y} stroke={C.text2} strokeWidth={0.8} strokeDasharray="3 3" /> : null}
            {cPrice !== undefined ? (
              <>
                <Rect x={pw + 1} y={cross.y - 8} width={AXIS - 2} height={16} rx={3} fill={C.raise2} />
                <SvgText x={pw + AXIS / 2} y={cross.y + 3.5} fontSize={10} fontFamily={F.m} fill={C.text} textAnchor="middle">
                  {px(cPrice)}
                </SvgText>
              </>
            ) : null}
            <Rect x={Math.max(0, Math.min(pw - 92, cx - 46))} y={H - TIME_H + 1} width={92} height={TIME_H - 2} rx={3} fill={C.raise2} />
            <SvgText x={Math.max(46, Math.min(pw - 46, cx))} y={H - 5} fontSize={10} fontFamily={F.m} fill={C.text} textAnchor="middle">
              {timeLabel(cc.t, ms, true)}
            </SvgText>
          </>
        ) : null}
      </Svg>
      <View style={StyleSheet.absoluteFill} {...pan.panHandlers} />
      {!isAuto(pv.current) ? (
        <Pressable onPress={() => ((pv.current = AUTO), redraw())} hitSlop={6} style={{ position: 'absolute', left: pw + 6, top: priceH - 22, width: AXIS - 12, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: C.raise2 }}>
          <T w="s" style={{ fontSize: 10, color: C.text2 }}>
            auto
          </T>
        </Pressable>
      ) : null}
      <View pointerEvents="none" style={{ position: 'absolute', left: 6, top: 4, right: AXIS + 4 }}>
        {cc ? (
          <T style={{ fontSize: 10.5, color: C.text2 }} numberOfLines={2}>
            O <T style={{ fontSize: 10.5, color: C.text }}>{px(cc.o)}</T> H <T style={{ fontSize: 10.5, color: C.text }}>{px(cc.h)}</T> L <T style={{ fontSize: 10.5, color: C.text }}>{px(cc.l)}</T> C{' '}
            <T style={{ fontSize: 10.5, color: cc.c >= cc.o ? C.pos : C.neg }}>{px(cc.c)}</T> <T style={{ fontSize: 10.5, color: cc.c >= cc.o ? C.pos : C.neg }}>{pct(cc.o ? cc.c / cc.o - 1 : 0)}</T> V <T style={{ fontSize: 10.5, color: C.text }}>{compact(cc.v)}</T>
          </T>
        ) : null}
        {p.indicator !== 'off' && lines.length ? (
          <T style={{ fontSize: 10.5, color: C.text3 }} numberOfLines={1}>
            {MA_PERIODS.map((n, i) => (
              <T key={n} style={{ fontSize: 10.5, color: MA_COLORS[i] }}>
                {(p.indicator === 'ma' ? 'MA' : 'EMA') + n} {px(lines[i][legendAt])}
                {'  '}
              </T>
            ))}
          </T>
        ) : null}
      </View>
    </View>
  )
})

/** A line across the plot (when its price is in sight) with its name on the left and its price on the axis. */
function PriceTag({ y, x, w, text, value, color, line }: { y: number; x: number; w: number; text: string; value: string; color: string; line: boolean }) {
  const lw = 8 + text.length * 6
  return (
    <>
      {line ? <Line x1={0} x2={x} y1={y} y2={y} stroke={color} strokeWidth={1} strokeDasharray="5 4" opacity={0.85} /> : null}
      <Rect x={2} y={y - 7.5} width={lw} height={15} rx={3} fill={C.well} stroke={color} strokeWidth={0.8} />
      <SvgText x={2 + lw / 2} y={y + 3.5} fontSize={9.5} fontFamily={F.m} fill={color} textAnchor="middle">
        {text}
      </SvgText>
      <Rect x={x + 1} y={y - 8} width={w - x - 2} height={16} rx={3} fill={C.well} stroke={color} strokeWidth={0.8} />
      <SvgText x={x + (w - x) / 2} y={y + 3.5} fontSize={10} fontFamily={F.m} fill={color} textAnchor="middle">
        {value}
      </SvgText>
    </>
  )
}
