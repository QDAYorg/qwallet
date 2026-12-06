// «Order book» and «Trades» of the «Perps» window. The book is the socket's l2Book for the open market (subscribed only
// while the tab is open), 5–15 levels a side by the room there is, depth bars of the running total, the spread line,
// grouping by a price step; a tap on a price hands it to the order ticket as the limit price. Trades are the socket's
// prints of the market, newest first.
import { memo, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { bookView, loadBook, parseBook, tickOptions, type Book, type HlSocket, type HlTrade } from '@qwallet/core/hyperliquid'
import { DOWN, px, qty, UP } from './perps-fmt'
import { Feed, useFeed } from './perps-live'
import { C, T } from './ui'

const ROW = 19
const HEAD = 20
const MID = 36

export const BookPane = memo(function BookPane({ coin, sock, height, pick }: { coin: string; sock: HlSocket | null; height: number; pick: (px: number) => void }) {
  const feed = useMemo(() => new Feed<Book | null>(null), [coin])
  const [step, setStep] = useState(0)
  useEffect(() => {
    let live = true
    setStep(0)
    loadBook(coin).then((b) => live && !feed.get() && feed.set(b), () => undefined)
    const off = sock?.on({ type: 'l2Book', coin }, (d) => d?.coin === coin && feed.set(parseBook(d)))
    return () => ((live = false), off?.())
  }, [coin, sock])
  const book = useFeed(feed, 300)
  const n = Math.max(5, Math.min(15, Math.floor((height - HEAD - MID) / 2 / ROW)))
  const ticks = tickOptions(book?.bids[0]?.px || book?.asks[0]?.px || 0)
  const v = useMemo(() => (book ? bookView(book, n, step ? ticks[step] : 0) : null), [book, n, step])
  if (!v) return <ActivityIndicator color={C.text3} style={{ height }} />
  const asks = [...v.asks].reverse()
  const row = (r: { px: number; sz: number; total: number }, side: 'bid' | 'ask') => (
    <Pressable key={side + r.px} onPress={() => pick(r.px)} style={({ pressed }) => [{ height: ROW, flexDirection: 'row', alignItems: 'center' }, pressed && { backgroundColor: C.raise }]}>
      <View style={{ position: 'absolute', right: 0, top: 1, bottom: 1, width: `${v.max ? Math.min(100, (r.total / v.max) * 100) : 0}%`, backgroundColor: side === 'bid' ? UP : DOWN, opacity: 0.13 }} />
      <T w="m" style={{ flex: 1, fontSize: 12, color: side === 'bid' ? C.pos : C.neg }}>
        {px(r.px)}
      </T>
      <T style={{ flex: 1, fontSize: 12, color: C.text2, textAlign: 'right' }}>{qty(r.sz)}</T>
      <T style={{ flex: 1, fontSize: 12, color: C.text3, textAlign: 'right' }}>{qty(r.total)}</T>
    </Pressable>
  )
  return (
    <View style={{ height, overflow: 'hidden' }}>
      <View style={{ height: HEAD, flexDirection: 'row', alignItems: 'center' }}>
        <T style={{ flex: 1, fontSize: 11, color: C.text3 }}>Price</T>
        <T style={{ flex: 1, fontSize: 11, color: C.text3, textAlign: 'right' }}>Size ({coin})</T>
        <T style={{ flex: 1, fontSize: 11, color: C.text3, textAlign: 'right' }}>Total</T>
      </View>
      <View style={{ height: n * ROW, justifyContent: 'flex-end' }}>{asks.map((r) => row(r, 'ask'))}</View>
      <View style={{ height: MID, flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: 1, borderBottomWidth: 1, borderColor: C.line }}>
        <T w="s" style={{ fontSize: 16 }}>{px(v.mid)}</T>
        <T style={{ flex: 1, fontSize: 11, color: C.text3 }}>
          spread {px(v.spread)} · {(v.spreadPct * 100).toFixed(3)}%
        </T>
        <Pressable onPress={() => setStep((step + 1) % ticks.length)} hitSlop={8} style={{ paddingHorizontal: 9, height: 24, borderRadius: 8, borderWidth: 1, borderColor: C.line2, justifyContent: 'center' }}>
          <T w="m" style={{ fontSize: 11.5, color: C.text2 }}>
            tick {step ? String(ticks[step]) : '—'}
          </T>
        </Pressable>
      </View>
      <View style={{ height: n * ROW }}>{v.bids.map((r) => row(r, 'bid'))}</View>
    </View>
  )
})

const hms = (t: number) => {
  const d = new Date(t)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, '0')).join(':')
}
export const TradesPane = memo(function TradesPane({ feed, coin, height }: { feed: Feed<HlTrade[]>; coin: string; height: number }) {
  const list = useFeed(feed, 300)
  const n = Math.max(5, Math.floor((height - HEAD) / ROW))
  const shown = list.filter((t) => t.coin === coin).slice(0, n)
  return (
    <View style={{ height, overflow: 'hidden' }}>
      <View style={{ height: HEAD, flexDirection: 'row', alignItems: 'center' }}>
        <T style={{ flex: 1, fontSize: 11, color: C.text3 }}>Time</T>
        <T style={{ flex: 1, fontSize: 11, color: C.text3, textAlign: 'right' }}>Price</T>
        <T style={{ flex: 1, fontSize: 11, color: C.text3, textAlign: 'right' }}>Size ({coin})</T>
      </View>
      {!shown.length ? <ActivityIndicator color={C.text3} style={{ marginTop: 30 }} /> : null}
      {shown.map((t, i) => (
        <View key={t.tid + ':' + t.time + ':' + i} style={{ height: ROW, flexDirection: 'row', alignItems: 'center' }}>
          <T style={{ flex: 1, fontSize: 12, color: C.text3 }}>{hms(t.time)}</T>
          <T w="m" style={{ flex: 1, fontSize: 12, color: t.isBuy ? C.pos : C.neg, textAlign: 'right' }}>
            {px(t.px)}
          </T>
          <T style={{ flex: 1, fontSize: 12, color: C.text2, textAlign: 'right' }}>{qty(t.sz)}</T>
        </View>
      ))}
    </View>
  )
})
