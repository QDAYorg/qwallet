// "Card": the person's own stablecoin cards (KAST, Gnosis Pay, or any other), topped up from the wallet. The cards
// sit in a swipe carousel like Google Wallet: the chosen one in front with a peek of the next and dots under it, its
// buttons, balance and history below; the last chosen card is remembered; «Add card» is the last slide; a long
// press (or ⋯ on the card) opens rename, addresses and delete (delete with the fingerprint).
// KAST and other custodial cards have no readable balance (KAST has no public API): the tab shows what this wallet
// sent in 30 days and, per top-up, "in transit" until the transfer to the deposit address is confirmed on-chain (a
// bridge: until LI.FI reports the receiving transaction), then "on card". Checking an address reads the chain only
// (core/cardcheck.ts): the address got deposits and they were swept onward, so the provider still serves it.
// Gnosis Pay spends from the person's own Safe on Gnosis Chain: its card shows the Safe's live balance (display
// cache first) and the Safe's recent transfers.
// Saved per wallet: provider, name, last 4 digits (display only) and the deposit address of each network and coin,
// pasted from the card's app. Never the card number, CVV or login. A new or changed address asks for the fingerprint
// after the screen has shown old → new; every address goes through the usual poisoning checks.
// A top-up is a plain send when the coin and network match a deposit address, else a LI.FI swap or bridge delivered
// straight to the deposit address: core's swapRequest takes only a CardRecipient made from the saved card.
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Clipboard from 'expo-clipboard'
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { ActivityIndicator, Linking, Modal, Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native'
import Svg, { Defs, LinearGradient, Path, RadialGradient, Rect, Stop } from 'react-native-svg'
import {
  accepts,
  cardNet,
  cardProblem,
  cardRecipient,
  cardRoutes,
  cardStatus,
  cardTotals,
  CARD_NETS,
  coinCurrency,
  currencySign,
  depositChanges,
  depositProblem,
  evmChain,
  formatUnits,
  gnosisPaySafe,
  gnosisPayView,
  holdingNet,
  providerOf,
  routeFor,
  safeTotals,
  staleDeposits,
  staleText,
  type Card,
  type CardCoin,
  type CardDeposit,
  type CardNet,
  type CardRecipient,
  type CardRoute,
  type CheckVerdict,
  type ProviderId,
  type SafeView
} from '@qwallet/core'
import { etaText, usdText, type SwapToken } from '@qwallet/core/evm/swapTokens'
import { cacheOwner } from '@qwallet/core/viewcache'
import { Updating, useCachedView } from './cached-view'
import { kickBridges, prepareEvm, quoteEvm, sent, waitApproval, type QuoteView } from './evmswap-flow'
import { BridgeNote } from './evmswap'
import { openInApp } from './links'
import { Dim, errText, Muted, Page, Row, short } from './parts'
import { Btn, C, F, Groups, Icon, Input, logo, Note, PAD, st, T, TokenIcon, Dropdown } from './ui'
import { activeRow, cardsOf, cardWallet, checkCardAddress, checkCardDeposit, dropPending, load, prepareSend, removeCard, saveCard, type Asset, type Preview, type Store } from './wallet'

export type CardSheet = { kind: 'cardEdit'; provider?: ProviderId; id?: string; del?: boolean } | { kind: 'cardTop'; id: string }
type ConfirmUi = (p: { p: Preview; done: () => void }) => ReactNode

const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const trim = (ui: string) => (ui.includes('.') ? ui.replace(/(\.\d{0,6})\d*$/, '$1').replace(/0+$/, '').replace(/\.$/, '') : ui)
const keyOf = (a: Asset) => a.chain + (a.chainId || '') + a.id
const rid = () => Math.random().toString(36).slice(2) + Date.now().toString(36)
const where = (d: Pick<CardDeposit, 'net' | 'coin'>) => `${d.coin} on ${cardNet(d.net).name}`
const depKey = (d: Pick<CardDeposit, 'net' | 'coin'>) => d.net + ':' + d.coin
const day = (t: number) => new Date(t).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const toneColor = (t: CheckVerdict['tone']) => (t === 'pos' ? C.pos : t === 'neg' ? C.neg : t === 'warn' ? C.warn : C.text2)
const SLIPPAGE = 0.005
const QUICK = [10, 50, 100]
const COIN_WORD: Partial<Record<CardCoin, string>> = { EURe: 'EURe · euro', GBPe: 'GBPe · pounds', 'USDC.e': 'USDC.e · dollars' }
/** The providers' own accents, kept faint on the graphite: KAST's mint, Gnosis Pay's lime (from gnosispay.com). */
const ACCENT: Partial<Record<ProviderId, string>> = { kast: '#1EBA98', gnosispay: '#CBFB6C' }
const closing = (p: ReturnType<typeof providerOf>, now = Date.now()) =>
  p.closes ? (now < p.closes ? `${p.name} is closing its card on December 20, 2026. The money in your Safe stays yours, but there is no point topping up the card after that. Euro accounts are moving to Rebind.` : `The ${p.name} card closed on December 20, 2026. The money in your Safe is yours: withdraw it at app.gnosispay.com/withdraw.`) : null

/* ---------------- the card itself ---------------- */
/** The card face stays graphite in the light theme, so its text is light, not the app's ink. */
const ON_CARD = { text: '#f4f4f5', text2: 'rgba(244,244,245,0.62)' }
/** A plain metal chip with its contact lines, light enough to read on graphite. */
function Chip() {
  return (
    <Svg width={44} height={33} viewBox="0 0 44 33">
      <Rect x="0.5" y="0.5" width="43" height="32" rx="6.5" ry="6.5" fill="#d9d4c3" stroke="#a9a28c" strokeWidth={1} />
      <Path d="M0.5 11.5H15M0.5 21.5H15M29 11.5H43.5M29 21.5H43.5M15 0.5V32.5M29 0.5V32.5M15 16.5H29" stroke="#a9a28c" strokeWidth={1} fill="none" />
    </Svg>
  )
}
/** The card as a card: graphite with a fine sheen, a faint tint of the provider's colour, a metal chip, its mark, the name and •••• last 4. */
function CardFace({ c, menu }: { c: Card; menu?: () => void }) {
  const accent = ACCENT[c.provider]
  const id = 'c' + c.id.replace(/\W/g, '')
  const sub = c.provider === 'kast' ? 'Stablecoin Visa' : c.provider === 'gnosispay' ? 'Visa from your own Safe' : 'Stablecoin card'
  return (
    <View style={{ aspectRatio: 1.586, borderRadius: 22, overflow: 'hidden', padding: 20, justifyContent: 'space-between' }}>
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id={id + 'bg'} x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#34353a" />
              <Stop offset="0.45" stopColor="#222326" />
              <Stop offset="1" stopColor="#141517" />
            </LinearGradient>
            <LinearGradient id={id + 'sheen'} x1="0" y1="0" x2="1" y2="0.6">
              <Stop offset="0" stopColor="#ffffff" stopOpacity="0.10" />
              <Stop offset="0.5" stopColor="#ffffff" stopOpacity="0" />
            </LinearGradient>
            {accent ? (
              <RadialGradient id={id + 'tint'} cx="100%" cy="100%" rx="85%" ry="95%">
                <Stop offset="0" stopColor={accent} stopOpacity="0.22" />
                <Stop offset="1" stopColor={accent} stopOpacity="0" />
              </RadialGradient>
            ) : null}
          </Defs>
          {/* Android does not clip SVG to the rounded view: the shape itself is rounded */}
          <Rect x="0" y="0" width="100%" height="100%" rx={22} ry={22} fill={`url(#${id}bg)`} />
          {accent ? <Rect x="0" y="0" width="100%" height="100%" rx={22} ry={22} fill={`url(#${id}tint)`} /> : null}
          <Rect x="0" y="0" width="100%" height="100%" rx={22} ry={22} fill={`url(#${id}sheen)`} />
          <Rect x="0.5" y="0.5" width="99.6%" height="99.4%" rx={21.5} ry={21.5} fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth={1} />
        </Svg>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <ProviderMark c={c} size={22} />
        {menu ? (
          <Pressable hitSlop={12} onPress={menu} accessibilityLabel="Card menu" style={({ pressed }) => [{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.06)' }, pressed && { opacity: 0.6 }]}>
            <Icon name="dots" size={20} color={ON_CARD.text2} weight="bold" />
          </Pressable>
        ) : (
          <Icon name="card" size={22} color={ON_CARD.text2} />
        )}
      </View>
      <Chip />
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 }}>
        <View style={{ flexShrink: 1 }}>
          <T w="s" numberOfLines={1} style={{ fontSize: 17, color: ON_CARD.text }}>
            {c.name}
          </T>
          <T style={{ color: ON_CARD.text2, fontSize: 12.5 }}>{sub}</T>
        </View>
        {c.last4 ? (
          <T w="m" style={{ fontSize: 17, letterSpacing: 2, color: ON_CARD.text }}>
            •••• {c.last4}
          </T>
        ) : null}
      </View>
      {accent ? <View pointerEvents="none" style={{ position: 'absolute', left: 20, right: 20, bottom: 0, height: 2, borderRadius: 1, backgroundColor: accent, opacity: 0.35 }} /> : null}
    </View>
  )
}
/** KAST's name set as a wordmark (the official logo file from kast.xyz/media-kit is not bundled), Gnosis Pay's likewise, or the provider's name. */
function ProviderMark({ c, size }: { c: Pick<Card, 'provider' | 'providerName'>; size: number }) {
  if (c.provider === 'kast')
    return (
      <T w="b" style={{ fontSize: size, letterSpacing: size * 0.18, color: '#f4f4f5' }}>
        KAST
      </T>
    )
  if (c.provider === 'gnosispay')
    return (
      <T w="b" style={{ fontSize: size * 0.82, letterSpacing: 0.2, color: '#f4f4f5' }}>
        Gnosis Pay
      </T>
    )
  return (
    <T w="s" numberOfLines={1} style={{ fontSize: size * 0.8, color: ON_CARD.text }}>
      {c.providerName?.trim() || 'Card'}
    </T>
  )
}
/** The last slide: «Add card», a card-shaped outline. */
function AddFace({ onPress }: { onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [{ aspectRatio: 1.586, borderRadius: 22, borderWidth: 1.5, borderStyle: 'dashed', borderColor: C.line2, alignItems: 'center', justifyContent: 'center', gap: 10 }, pressed && { opacity: 0.7 }]}>
      <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="plus" size={22} color={C.text} />
      </View>
      <T w="s">Add card</T>
      <Dim>KAST, Gnosis Pay or another</Dim>
    </Pressable>
  )
}

/* ---------------- the tab ---------------- */
const PICK = 'qwallet.cardPick:'
const GAP = 12
const PEEK = 26

function ProviderRows({ open }: { open: (x: CardSheet) => void }) {
  const icon = (child: ReactNode, accent?: string) => <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center', borderBottomWidth: accent ? 2 : 0, borderColor: accent }}>{child}</View>
  return (
    <View>
      <Row first onPress={() => open({ kind: 'cardEdit', provider: 'kast' })}>
        {icon(
          <T w="b" style={{ fontSize: 11, letterSpacing: 1.5 }}>
            KAST
          </T>,
          ACCENT.kast
        )}
        <View style={{ flex: 1 }}>
          <T w="s">KAST</T>
          <Dim>USDC, USDT</Dim>
        </View>
        <Icon name="next" size={16} color={C.text3} />
      </Row>
      <Row onPress={() => open({ kind: 'cardEdit', provider: 'gnosispay' })}>
        {icon(
          <T w="b" style={{ fontSize: 11 }}>
            GP
          </T>,
          ACCENT.gnosispay
        )}
        <View style={{ flex: 1 }}>
          <T w="s">Gnosis Pay</T>
          <Dim>Safe on Gnosis · until December 20</Dim>
        </View>
        <Icon name="next" size={16} color={C.text3} />
      </Row>
      <Row onPress={() => open({ kind: 'cardEdit', provider: 'other' })}>
        {icon(<Icon name="card" size={20} color={C.text} />)}
        <View style={{ flex: 1 }}>
          <T w="s">Other card</T>
          <Dim>USDC, USDT</Dim>
        </View>
        <Icon name="next" size={16} color={C.text3} />
      </Row>
    </View>
  )
}

export function CardTab({ s, open, reload }: { s: Store; open: (x: CardSheet) => void; reload?: () => void }) {
  const cards = cardsOf(s)
  const { width } = useWindowDimensions()
  const w = Math.max(220, width - PAD * 2 - PEEK)
  const step = w + GAP
  const [at, setAt] = useState(0)
  const [menu, setMenu] = useState<Card | null>(null)
  const ref = useRef<ComponentRef<typeof ScrollView>>(null)
  const placed = useRef(false)
  const wallet = cardWallet(s)
  useEffect(() => void (s.journal.some((j) => j.kind === 'card' && j.bridge && j.status === 'sent') && kickBridges()), [])
  // the last chosen card of this wallet comes to the front
  useEffect(() => {
    placed.current = false
    void AsyncStorage.getItem(PICK + wallet).then(
      (id) => {
        const i = Math.max(0, cards.findIndex((c) => c.id === id))
        setAt(i)
        ref.current?.scrollTo({ x: i * step, animated: false })
        placed.current = true
      },
      () => (placed.current = true)
    )
  }, [wallet])
  const pick = (i: number) => {
    const n = Math.max(0, Math.min(cards.length, i))
    setAt(n)
    if (cards[n]) void AsyncStorage.setItem(PICK + wallet, cards[n].id).catch(() => undefined)
  }
  if (!cards.length)
    return (
      <View style={{ gap: 14, paddingTop: 6 }}>
        <T w="s" style={{ fontSize: 26, letterSpacing: -0.6 }}>
          Add your card
        </T>
        <ProviderRows open={open} />
      </View>
    )
  const cur = cards[Math.min(at, cards.length)] as Card | undefined
  return (
    <View style={{ gap: 18, paddingTop: 4 }}>
      <View>
        <ScrollView
          ref={ref}
          horizontal
          showsHorizontalScrollIndicator={false}
          snapToInterval={step}
          decelerationRate="fast"
          disableIntervalMomentum
          style={{ marginHorizontal: -PAD }}
          contentContainerStyle={{ paddingHorizontal: PAD, gap: GAP }}
          scrollEventThrottle={32}
          onContentSizeChange={() => placed.current && ref.current?.scrollTo({ x: Math.min(at, cards.length) * step, animated: false })}
          onScroll={(e) => {
            const i = Math.round(e.nativeEvent.contentOffset.x / step)
            if (placed.current && i !== at && i >= 0 && i <= cards.length) setAt(i)
          }}
          onMomentumScrollEnd={(e) => pick(Math.round(e.nativeEvent.contentOffset.x / step))}
        >
          {cards.map((c, i) => (
            <Pressable key={c.id} style={{ width: w }} onPress={() => (i !== at ? (ref.current?.scrollTo({ x: i * step }), pick(i)) : undefined)} onLongPress={() => setMenu(c)} delayLongPress={350}>
              <View style={{ opacity: i === at ? 1 : 0.55 }}>
                <CardFace c={c} menu={() => setMenu(c)} />
              </View>
            </Pressable>
          ))}
          <View style={{ width: w, opacity: at === cards.length ? 1 : 0.55 }}>
            <AddFace onPress={() => (at === cards.length ? open({ kind: 'cardEdit' }) : (ref.current?.scrollTo({ x: cards.length * step }), pick(cards.length)))} />
          </View>
        </ScrollView>
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 7, marginTop: 12 }}>
          {[...cards, null].map((c, i) => (
            <Pressable key={c?.id || 'add'} hitSlop={6} onPress={() => (ref.current?.scrollTo({ x: i * step }), pick(i))} accessibilityLabel={c ? `Card ${c.name}` : 'Add card'}>
              {c ? <View style={{ width: i === at ? 18 : 7, height: 7, borderRadius: 4, backgroundColor: i === at ? C.text : C.line2 }} /> : <Icon name="plus" size={10} color={i === at ? C.text : C.text3} weight="bold" />}
            </Pressable>
          ))}
        </View>
      </View>
      {cur ? <CardBlock key={cur.id} s={s} c={cur} open={open} reload={reload} /> : <ProviderRows open={open} />}
      {menu ? <CardMenu c={menu} close={() => setMenu(null)} open={open} reload={reload} /> : null}
    </View>
  )
}

/** Long press or ⋯: rename right here, the addresses, delete (on its own screen, with the fingerprint). */
function CardMenu({ c, close, open, reload }: { c: Card; close: () => void; open: (x: CardSheet) => void; reload?: () => void }) {
  const [name, setName] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const rename = async () => {
    if (!name?.trim()) return setError('Give the card a name')
    setBusy(true)
    try {
      // the addresses stay as they are: no fingerprint for a new name
      await saveCard({ ...c, name })
      reload?.()
      close()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const item = (icon: 'pencil' | 'card' | 'trash', label: string, onPress: () => void, danger?: boolean) => (
    <Pressable key={label} onPress={onPress} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14, paddingHorizontal: 6, borderRadius: 12 }, pressed && { backgroundColor: C.raise2 }]}>
      <Icon name={icon} size={19} color={danger ? C.neg : C.text} />
      <T w="m" style={{ color: danger ? C.neg : C.text }}>
        {label}
      </T>
    </Pressable>
  )
  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(12,12,12,0.35)' }]} onPress={close} />
      <View style={{ position: 'absolute', left: 12, right: 12, bottom: 24, padding: 14, borderRadius: 22, backgroundColor: C.bg, borderWidth: 1, borderColor: C.line2, gap: 4 }}>
        <T w="s" numberOfLines={1} style={{ fontSize: 16, paddingHorizontal: 6, paddingBottom: 6 }}>
          {c.name}
        </T>
        {name === null ? (
          <>
            {item('pencil', 'Rename', () => setName(c.name))}
            {item('card', providerOf(c.provider).single ? 'Safe address and currency' : 'Top-up addresses', () => (close(), open({ kind: 'cardEdit', id: c.id })))}
            {item('trash', 'Delete card', () => (close(), open({ kind: 'cardEdit', id: c.id, del: true })), true)}
          </>
        ) : (
          <View style={{ gap: 10, paddingTop: 4 }}>
            <Input value={name} onChangeText={setName} maxLength={32} placeholder="Card name" autoFocus />
            {error ? <Note level="block" text={error} /> : null}
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Btn title="Cancel" onPress={() => (setName(null), setError(''))} />
              </View>
              <View style={{ flex: 1 }}>
                <Btn primary title={busy ? 'Saving…' : 'Save'} disabled={busy} onPress={() => void rename()} />
              </View>
            </View>
          </View>
        )}
      </View>
    </Modal>
  )
}

function CardBlock({ s, c, open }: { s: Store; c: Card; open: (x: CardSheet) => void; reload?: () => void }) {
  const p = providerOf(c.provider)
  const mine = s.journal.filter((j) => j.kind === 'card' && j.card?.id === c.id && (j.account ?? 0) === (s.active ?? 0))
  const name = p.id === 'other' ? c.providerName?.trim() || 'card app' : p.name
  const watching = activeRow(s)?.kind === 'watch'
  const late = closing(p)
  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ flex: 1.2 }}>
          <Btn primary icon="plus" title="Top up" disabled={watching} onPress={() => open({ kind: 'cardTop', id: c.id })} />
        </View>
        {p.site ? (
          <View style={{ flex: 1 }}>
            <Btn icon="external" title={`Open ${name}`} onPress={() => void openInApp(p.site)} />
          </View>
        ) : null}
      </View>
      {late ? <Note level={Date.now() < p.closes! ? 'warn' : 'block'} text={late} /> : null}
      {p.ownAccount ? <SafePanel c={c} /> : null}
      <View>
        <Dim style={{ marginBottom: 2 }}>{p.single ? 'Safe' : 'Top-up addresses'}</Dim>
        {c.deposits.map((d, i) => (
          <View key={depKey(d)} style={[{ paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 }, i > 0 && { borderTopWidth: 1, borderColor: C.line }]}>
            <TokenIcon symbol={d.coin} chain={cardNet(d.net).family} chainId={cardNet(d.net).chainId} size={34} />
            <View style={{ flex: 1 }}>
              <T w="m">{where(d)}</T>
              <T numberOfLines={1} style={{ color: C.text3, fontSize: 13 }}>
                {short(d.address)}
              </T>
            </View>
          </View>
        ))}
        <Row onPress={() => open({ kind: 'cardEdit', id: c.id })}>
          <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="pencil" size={16} />
          </View>
          <T w="m" style={{ flex: 1 }}>
            {p.single ? 'Edit Safe address' : 'Edit addresses'}
          </T>
          <Icon name="next" size={16} color={C.text3} />
        </Row>
      </View>
      {!mine.length ? null : (
        <View>
          <Dim style={{ marginBottom: 2 }}>{p.ownAccount ? 'From this wallet' : 'Top-ups'}</Dim>
          {mine.slice(0, 20).map((j, i) => {
            const stt = cardStatus(j)
            const link = j.dest?.explorer || j.explorer
            return (
              <Row key={j.id} first={i === 0} onPress={link ? () => void openInApp(link) : undefined}>
                <TokenIcon symbol={j.card!.coin} chain={cardNet(j.card!.net).family} chainId={cardNet(j.card!.net).chainId} size={38} />
                <View style={{ flex: 1 }}>
                  <T w="m" numberOfLines={1}>
                    ${money(j.card!.usd)} · {where(j.card!)}
                  </T>
                  {j.flow ? (
                    <T numberOfLines={1} style={{ color: C.text2, fontSize: 13.5 }}>
                      {j.flow}
                    </T>
                  ) : null}
                  <Dim>
                    {day(j.t)}
                    <BridgeNote j={j} />
                    {j.error ? `. ${j.error}` : ''}
                  </Dim>
                </View>
                <T w="m" style={{ fontSize: 12.5, color: stt.tone === 'pos' ? C.pos : stt.tone === 'wait' ? C.text2 : C.neg }}>
                  {stt.text}
                </T>
              </Row>
            )
          })}
        </View>
      )}
    </View>
  )
}

/** Gnosis Pay: the Safe's balance and its recent transfers, from the chain (the display cache shows the last ones first). */
function SafePanel({ c }: { c: Card }) {
  const safe = gnosisPaySafe(c)
  const owner = useMemo(() => (safe ? cacheOwner([safe.address], true) : null), [safe?.address])
  const v = useCachedView<SafeView>(`gpay:${safe?.coin}`, owner, () => gnosisPayView(safe!.address, safe!.coin), { ttl: 60_000 })
  if (!safe) return null
  const sign = currencySign(safe.coin)
  const view = v.v
  const main = view?.balances.find((b) => b.symbol === safe.coin)
  const ui = (amount: bigint, d: number) => money(Number(formatUnits(amount, d)))
  const others = (view?.balances || []).filter((b) => b.symbol !== safe.coin && b.amount > 0n)
  const dec = main?.decimals ?? (safe.coin === 'USDC.e' ? 6 : 18)
  const t = view ? safeTotals(view.moves) : null
  const explorer = evmChain(100)?.explorer
  return (
    <View style={{ gap: 12 }}>
      <View style={[st.well, { paddingVertical: 14, gap: 6 }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Dim style={{ fontSize: 14 }}>Safe balance</Dim>
            <Updating on={v.updating} />
          </View>
          <Pressable hitSlop={8} onPress={v.reload} accessibilityLabel="Refresh balance">
            <Icon name="refresh" size={16} color={C.text3} />
          </Pressable>
        </View>
        <T w="dot" style={{ fontSize: 30, letterSpacing: -1.4 }}>
          {main ? `${sign}${ui(main.amount, dec)}` : v.updating ? '…' : '—'}
        </T>
        <Dim>
          {safe.coin} on Gnosis{t ? ` · 30 days: in ${sign}${ui(t.inn, dec)}, out ${sign}${ui(t.out, dec)}` : ''}
        </Dim>
        {others.length ? <Dim>Also in Safe: {others.map((b) => `${trim(formatUnits(b.amount, b.decimals))} ${b.symbol}`).join(', ')}</Dim> : null}
        {view && !view.deployed ? <Note level="warn" text="No Safe at this address: check the address in the Gnosis Pay app" /> : null}
        {v.error && !view ? <Note level="warn" text={`Cannot read the balance right now: ${v.error}`} /> : null}
      </View>
      <View>
        <Dim style={{ marginBottom: 2 }}>Safe activity{view?.span ? `, last ${Math.round(view.span / 86_400_000)} days` : ''}</Dim>
        {view?.historyError ? <Dim style={{ paddingVertical: 8 }}>{view.historyError}</Dim> : null}
        {view && !view.moves.length && !view.historyError ? <Dim style={{ paddingVertical: 10 }}>No activity.</Dim> : null}
        {(view?.moves || []).slice(0, 15).map((m, i) => (
          <Row key={(m.hash || '') + i} first={i === 0} onPress={m.hash && explorer ? () => void openInApp(`${explorer}/tx/${m.hash}`) : undefined}>
            <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name={m.dir === 'in' ? 'receive' : 'send'} size={18} />
            </View>
            <View style={{ flex: 1 }}>
              <T w="m">{m.dir === 'in' ? 'Top-up' : 'Card payment or withdrawal'}</T>
              <Dim>{day(m.t)}</Dim>
            </View>
            <T w="s" style={{ color: m.dir === 'in' ? C.pos : C.text }}>
              {m.dir === 'in' ? '+' : '−'}
              {sign}
              {ui(m.amount, dec)}
            </T>
          </Row>
        ))}
      </View>
    </View>
  )
}

/* ---------------- adding and changing a card ---------------- */
type Draft = { k: string; net: CardNet; coin: CardCoin; address: string }
type Verdict = { level: string; message: string } | null
const PROVIDERS: { value: ProviderId; label: string }[] = [
  { value: 'kast', label: 'KAST' },
  { value: 'gnosispay', label: 'Gnosis Pay' },
  { value: 'other', label: 'Other card' }
]
const firstOf = (id: ProviderId): { net: CardNet; coin: CardCoin } => {
  const p = providerOf(id)
  const n = CARD_NETS.find((x) => accepts(p, x.key).length)!
  return { net: n.key, coin: accepts(p, n.key)[0] }
}

export function CardEditScreen({ s, provider, id, del, back, reload }: { s: Store; provider?: ProviderId; id?: string; del?: boolean; back: () => void; reload: () => void }) {
  const old = id ? cardsOf(s).find((c) => c.id === id) : undefined
  const [prov, setProv] = useState<ProviderId>(old?.provider || provider || 'kast')
  const p = providerOf(prov)
  const label = (x: ProviderId) => (x === 'other' ? '' : providerOf(x).name)
  const [name, setName] = useState(old?.name || label(prov))
  const [providerName, setProviderName] = useState(old?.providerName || '')
  const [last4, setLast4] = useState(old?.last4 || '')
  const [rows, setRows] = useState<Draft[]>(() => (old ? old.deposits.map((d) => ({ net: d.net, coin: d.coin, address: d.address, k: rid() })) : [{ k: rid(), ...firstOf(prov), address: '' }]))
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({})
  const [review, setReview] = useState(false)
  const [ask, setAsk] = useState(!!del && !!old)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const newId = useMemo(rid, [])
  const cardId = old?.id || newId
  const nets = CARD_NETS.filter((n) => accepts(p, n.key).length)
  const set = (k: string, patch: Partial<Draft>) => setRows((l) => l.map((r) => (r.k === k ? { ...r, ...patch } : r)))
  const switchTo = (v: ProviderId) => {
    setProv(v)
    if (!name.trim() || PROVIDERS.some((x) => x.label === name)) setName(label(v))
    // rows on networks or coins the new provider does not take move to its first; one row only for a single account
    const q = providerOf(v)
    setRows((l) => {
      const fixed = l.map((r) => (accepts(q, r.net).includes(r.coin) ? r : { ...r, ...firstOf(v) }))
      return q.single ? fixed.slice(0, 1) : fixed
    })
  }
  // the poisoning checks of every pasted address: against this wallet, the book, past recipients, the card's other
  // addresses and its old address in this place (a lookalike of the old one is the classic swap)
  useEffect(() => {
    let live = true
    const h = setTimeout(() => {
      for (const r of rows) {
        if (depositProblem(r.net, r.address)) continue
        const was = old?.deposits.find((d) => d.net === r.net && d.coin === r.coin)?.address
        void checkCardAddress(s, cardNet(r.net).family, r.address.trim(), { cardId, net: r.net, coin: r.coin }, was && was !== r.address.trim() ? was : undefined).then(
          (v) => live && setVerdicts((m) => ({ ...m, [r.k]: v.code === 'new' ? null : v })),
          () => undefined
        )
      }
    }, 300)
    return () => ((live = false), clearTimeout(h))
  }, [JSON.stringify(rows.map((r) => [r.net, r.coin, r.address]))])
  const deposits: CardDeposit[] = rows.map(({ net, coin, address }) => ({ net, coin, address: address.trim() }))
  const draft: Card = { id: cardId, provider: prov, providerName: prov === 'other' ? providerName : undefined, name, last4, deposits, added: old?.added || Date.now() }
  const changes = depositChanges(old?.deposits || [], deposits)
  const blocked = rows.find((r) => verdicts[r.k]?.level === 'block')
  const appName = p.id === 'other' ? 'card' : p.name
  const next = () => {
    setError('')
    const bad = cardProblem(draft)
    if (bad) return setError(bad)
    if (blocked) return setError(`${where(blocked)}: ${verdicts[blocked.k]!.message}`)
    setReview(true)
  }
  const save = async () => {
    setBusy(true)
    setError('')
    try {
      // an unchanged address keeps its date and last check (wallet.ts saveCard)
      await saveCard(draft)
      reload()
      back()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    setBusy(true)
    try {
      await removeCard(cardId)
      reload()
      back()
    } catch (e) {
      setError(errText(e))
      if (!del) setAsk(false)
    } finally {
      setBusy(false)
    }
  }
  if (ask)
    return (
      <Page title="Delete card" back={() => (del ? back() : setAsk(false))} footer={<><Btn danger icon="finger" title={busy ? 'Deleting…' : 'Delete with fingerprint'} disabled={busy} onPress={remove} /><Btn title="Keep" onPress={() => (del ? back() : setAsk(false))} /></>}>
        <Muted>
          The wallet will forget the card "{old?.name}" and {p.single ? 'its Safe address' : 'its top-up addresses'}. The card itself and the money {p.ownAccount ? 'in the Safe stay yours' : `on it stay with ${p.id === 'other' ? 'the provider' : p.name}`}. Top-ups stay in History.
        </Muted>
        {error ? <Note level="block" text={error} /> : null}
      </Page>
    )
  if (review)
    return (
      <Page title={old ? 'Review changes' : 'Review addresses'} back={() => setReview(false)} footer={<><Btn primary icon={changes.length ? 'finger' : undefined} title={busy ? 'Saving…' : changes.length ? 'Save with fingerprint' : 'Save'} disabled={busy} onPress={save} />{error ? <Note level="block" text={error} /> : null}</>}>
        <Muted>Check the addresses against the {appName} app.</Muted>
        {!changes.length ? <Dim>No address changes.</Dim> : null}
        {changes.map((c) => (
          <View key={c.net + c.coin} style={[st.well, { paddingVertical: 14, gap: 10 }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <TokenIcon symbol={c.coin} chain={cardNet(c.net).family} chainId={cardNet(c.net).chainId} size={30} />
              <T w="s" style={{ flex: 1 }}>
                {where(c)}
              </T>
              <Dim>{!c.old ? 'new' : !c.new ? 'removed' : 'changed'}</Dim>
            </View>
            {c.old ? (
              <View style={{ gap: 2 }}>
                <Dim>Old</Dim>
                <View style={{ opacity: c.new ? 0.55 : 1 }}>
                  <Groups a={c.old} />
                </View>
              </View>
            ) : null}
            {c.new ? (
              <View style={{ gap: 2 }}>
                {c.old ? <Dim>New</Dim> : null}
                <Groups a={c.new} />
              </View>
            ) : null}
          </View>
        ))}
        {rows.map((r) => (verdicts[r.k] && changes.some((c) => c.net === r.net && c.coin === r.coin && c.new) ? <Note key={r.k} level={verdicts[r.k]!.level} text={`${where(r)}: ${verdicts[r.k]!.message}`} /> : null))}
      </Page>
    )
  return (
    <Page title={old ? 'Card' : prov === 'other' ? 'Other card' : `${p.name} card`} back={back} footer={<><Btn primary title="Next" onPress={next} />{error ? <Note level="block" text={error} /> : null}</>}>
      {!old ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Dim style={{ fontSize: 14 }}>Card</Dim>
          <Dropdown value={prov} options={PROVIDERS} onChange={(v) => switchTo(v as ProviderId)} />
        </View>
      ) : null}
      {prov === 'other' ? <Input placeholder="Card issuer (such as Bybit Card)" value={providerName} onChangeText={setProviderName} maxLength={24} /> : null}
      <Input placeholder="Card name" value={name} onChangeText={setName} maxLength={32} />
      <Input placeholder="Last 4 digits (optional)" value={last4} onChangeText={(v) => setLast4(v.replace(/\D/g, '').slice(0, 4))} keyboardType="number-pad" maxLength={4} />
      <View style={{ gap: 6, marginTop: 4 }}>
        <T w="s" style={{ fontSize: 16 }}>
          {p.single ? 'Your Safe' : 'Top-up addresses'}
        </T>
        <Dim>{p.where}</Dim>
      </View>
      {rows.map((r) => {
        const bad = r.address.trim() ? depositProblem(r.net, r.address) : null
        const v = verdicts[r.k]
        const coins = accepts(p, r.net)
        return (
          <View key={r.k} style={[st.well, { paddingVertical: 12, gap: 10 }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <Dropdown value={r.net} options={nets.map((n) => ({ value: n.key, label: n.name, icon: logo(n.logo) }))} onChange={(net) => set(r.k, { net: net as CardNet, coin: accepts(p, net as CardNet).includes(r.coin) ? r.coin : accepts(p, net as CardNet)[0] })} />
              <Dropdown value={r.coin} minWidth={110} options={coins.map((c) => ({ value: c, label: (p.single && COIN_WORD[c]) || c, icon: logo(c === 'USDC.e' ? 'usdc' : c.toLowerCase()) }))} onChange={(coin) => set(r.k, { coin: coin as CardCoin })} />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <TextInput
                value={r.address}
                onChangeText={(t) => set(r.k, { address: t })}
                placeholder={p.single ? 'Safe address on Gnosis' : `Address for ${where(r)}`}
                placeholderTextColor={C.text3}
                autoCapitalize="none"
                autoCorrect={false}
                selectionColor="rgba(215,25,33,0.35)" cursorColor={C.text}
                style={{ flex: 1, minHeight: 44, padding: 0, color: C.text, fontFamily: F.r, fontSize: 14.5 }}
                multiline
              />
              <Pressable hitSlop={8} onPress={() => void Clipboard.getStringAsync().then((t) => set(r.k, { address: t.trim() }), () => undefined)}>
                <T w="s" style={{ fontSize: 13 }}>
                  Paste
                </T>
              </Pressable>
            </View>
            {bad ? <Note level="block" text={bad} /> : v ? <Note level={v.level === 'block' ? 'block' : v.level === 'warn' ? 'warn' : 'ok'} text={v.message} /> : null}
            {rows.length > 1 ? (
              <Pressable hitSlop={8} onPress={() => setRows((l) => l.filter((x) => x.k !== r.k))} style={{ alignSelf: 'flex-start' }}>
                <T style={{ fontSize: 13, color: C.text2 }}>Remove this address</T>
              </Pressable>
            ) : null}
          </View>
        )
      })}
      {p.single ? null : (
        <Btn
          small
          icon="plus"
          title="Add address"
          onPress={() => {
            const free = nets.flatMap((n) => accepts(p, n.key).map((coin) => ({ net: n.key, coin }))).find((x) => !rows.some((r) => r.net === x.net && r.coin === x.coin))
            if (free) setRows((l) => [...l, { k: rid(), ...free, address: '' }])
          }}
        />
      )}
      {old ? (
        <Pressable onPress={() => setAsk(true)} style={{ alignSelf: 'flex-start', paddingVertical: 6 }}>
          <T style={{ color: C.neg, fontSize: 14 }}>Delete card</T>
        </Pressable>
      ) : null}
    </Page>
  )
}

/* ---------------- a top-up ---------------- */
const tokenOf = (a: Asset): SwapToken => ({ chain: a.chain as 'solana' | 'evm', chainId: a.chainId, id: a.id, symbol: a.symbol, decimals: a.decimals, icon: a.icon })
const routeText = (r: CardRoute) => {
  const to = where(r.deposit)
  const fromNet = cardNet(holdingNet(r.from)!).name
  if (r.kind === 'send') return `Directly to the address for ${to}`
  if (r.kind === 'swap') return `Swap ${r.from.symbol} to ${r.deposit.coin} on ${fromNet}, straight to the card`
  return `Bridge ${fromNet} to ${cardNet(r.deposit.net).name}, ${r.deposit.coin} straight to the card`
}

export function CardTopUpScreen({ s, assets, id, back, Confirm }: { s: Store; assets: Asset[]; id: string; back: () => void; Confirm: ConfirmUi }) {
  const card = cardsOf(s).find((c) => c.id === id)
  const p = providerOf(card?.provider || 'other')
  const [usd, setUsd] = useState('')
  const [pick, setPick] = useState(false)
  const [fromKey, setFromKey] = useState('')
  const [quote, setQuote] = useState<QuoteView | null>(null)
  const [quoting, setQuoting] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [step, setStep] = useState<'approve' | 'swap'>('swap')
  const [waiting, setWaiting] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [rechecks, setRechecks] = useState<Record<string, CheckVerdict | 'busy'>>({})
  const refreshes = useRef(0)
  const mainnet = s.settings.mainnet
  const holdings = useMemo(() => assets.filter((a) => BigInt(a.amount) > 0n && !a.spam && holdingNet(a)), [assets])
  const valid = /^\d+(\.\d{1,2})?$/.test(usd) && Number(usd) > 0
  const num = valid ? Number(usd) : 0
  const routes = useMemo(() => (card && num ? cardRoutes(card, holdings, num) : []), [card, holdings, num])
  const chosen = (fromKey && holdings.find((a) => keyOf(a) === fromKey)) || (routes[0]?.from as Asset | undefined)
  const route = card && chosen && num ? routeFor(card, chosen, num, holdings) : null
  const ok = route && 'kind' in route ? route : null
  const recipient = useMemo<CardRecipient | null>(() => {
    try {
      return card && ok ? cardRecipient(card, ok.deposit) : null
    } catch {
      return null
    }
  }, [card?.id, ok?.deposit.net, ok?.deposit.coin, card && JSON.stringify(card.deposits.map((d) => [d.net, d.coin, d.address]))])
  const toTok = (r: CardRoute): SwapToken => ({ chain: r.to.chain as 'solana' | 'evm', chainId: r.to.chainId, id: r.to.id, symbol: r.to.symbol, decimals: r.to.decimals, icon: undefined })
  const lifi = ok && ok.kind !== 'send'
  // the 30-day reminder: the address this top-up goes to (or the first old one before a route is chosen)
  const stale = card ? staleDeposits(card) : []
  const old = ok ? stale.find((x) => depKey(x.deposit) === depKey(ok.deposit)) : stale[0]
  const recheck = old ? rechecks[depKey(old.deposit)] : undefined
  const runCheck = async (d: CardDeposit) => {
    setRechecks((m) => ({ ...m, [depKey(d)]: 'busy' }))
    const v = await checkCardDeposit(s, card!.id, d).catch((e): CheckVerdict => ({ tone: 'warn', title: `Could not check: ${errText(e)}`, lines: [] }))
    setRechecks((m) => ({ ...m, [depKey(d)]: v }))
  }

  useEffect(() => kickBridges(), [])
  useEffect(() => {
    setQuote(null)
    setError('')
    if (!mainnet || !ok || !lifi || !recipient) return
    setQuoting(true)
    let live = true
    const h = setTimeout(() => {
      quoteEvm(s, tokenOf(chosen as Asset), toTok(ok), ok.amount, SLIPPAGE, recipient)
        .then((q) => live && setQuote(q), (e) => live && setError(errText(e)))
        .finally(() => live && setQuoting(false))
    }, 500)
    return () => ((live = false), clearTimeout(h))
  }, [ok && ok.from && keyOf(ok.from as Asset), ok?.amount, ok?.deposit.net, ok?.deposit.coin, recipient, mainnet])

  const prepare = async (): Promise<{ step: 'approve' | 'swap'; preview: Preview }> => {
    if (!ok || !recipient || !chosen) throw new Error('No route')
    if (ok.kind === 'send') return { step: 'swap', preview: await prepareSend(s, chosen as Asset, ok.amount, recipient.address, false, recipient) }
    return prepareEvm(s, tokenOf(chosen as Asset), toTok(ok), ok.amount, SLIPPAGE, recipient)
  }
  const show = (r: { step: 'approve' | 'swap'; preview: Preview }) => (setStep(r.step), setPreview(r.preview))
  const go = async () => {
    setBusy(true)
    setError('')
    refreshes.current = 0
    try {
      show(await prepare())
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  // a LI.FI quote of a shown preview runs out: take it back (unless it is being signed) and show a fresh one
  useEffect(() => {
    if (!preview || preview.level === 'block' || !lifi) return
    const t = setTimeout(async () => {
      if (!dropPending(preview.id)) return
      if (++refreshes.current > 4) {
        setPreview(null)
        setError('The quote expired. Tap "Review transfer" again')
        return
      }
      try {
        const r = await prepare()
        show({ ...r, preview: { ...r.preview, flags: [{ level: 'info', message: 'The quote was updated: check the amounts again' }, ...r.preview.flags] } })
      } catch (e) {
        setPreview(null)
        setError(errText(e))
      }
    }, Math.max(1000, preview.expiresAt - Date.now() - 1500))
    return () => clearTimeout(t)
  }, [preview?.id])
  // "Done" or "Cancel" on the confirm screen: a sent approval goes on to the transfer; a sent top-up closes the
  // screen (its history row shows where it is); a cancelled or failed one returns to the form
  const done = async () => {
    const pv = preview!
    dropPending(pv.id)
    if (step === 'approve' && sent.has(pv.id)) {
      setPreview(null)
      setWaiting('Approval sent. Waiting for the network…')
      try {
        if ((await waitApproval(pv.id)) !== 'confirmed') throw new Error('The approval failed on the network. The top-up did not start')
        setWaiting('Approval confirmed. Preparing the transfer…')
        show(await prepare())
      } catch (e) {
        setError(errText(e))
      } finally {
        setWaiting('')
      }
      return
    }
    if ((await load()).journal.some((j) => j.id === pv.id)) return back()
    setPreview(null)
  }

  if (!card)
    return (
      <Page title="Top up" back={back}>
        <Muted>Card not found.</Muted>
      </Page>
    )
  if (preview) return <Confirm key={preview.id} p={preview} done={() => void done()} />
  if (pick)
    return (
      <Page title="Pay with" back={() => setPick(false)}>
        <View>
          {holdings.map((a, i) => {
            const r = routeFor(card, a, num || p.minUsd || 1, holdings)
            const can = 'kind' in r
            return (
              <Row key={keyOf(a)} first={i === 0} onPress={can ? () => (setFromKey(keyOf(a)), setPick(false)) : undefined}>
                <View style={{ opacity: can ? 1 : 0.5 }}>
                  <TokenIcon symbol={a.symbol} icon={a.icon} chain={a.chain} chainId={a.chainId} />
                </View>
                <View style={{ flex: 1 }}>
                  <T w="s" style={can ? undefined : { color: C.text2 }}>
                    {a.symbol} <T style={{ fontSize: 12.5, color: C.text3 }}>{a.chainName}</T>
                  </T>
                  <T numberOfLines={2} style={{ color: C.text3, fontSize: 13 }}>{can ? routeText(r) : r.none}</T>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <T w="s">{trim(a.ui)}</T>
                  {a.usd !== undefined ? <Dim>${money(a.usd)}</Dim> : null}
                </View>
              </Row>
            )
          })}
        </View>
      </Page>
    )
  const arrives = ok ? (ok.kind === 'send' ? `${ok.amount} ${ok.deposit.coin}` : quote ? `≈ ${quote.out} ${ok.deposit.coin}` : quoting ? '…' : '') : ''
  const kv = (k: string, v: string) => (
    <View key={k} style={{ flexDirection: 'row', gap: 12, minHeight: 24 }}>
      <Dim style={{ fontSize: 14 }}>{k}</Dim>
      <T style={{ flex: 1, fontSize: 14.5, textAlign: 'right' }}>{v}</T>
    </View>
  )
  const lowOut = quote && p.minUsd && Number(quote.out) < p.minUsd
  const late = closing(p)
  const title = !mainnet ? 'Mainnet only' : waiting ? 'Waiting for network…' : busy ? 'Preparing transfer…' : !valid ? 'Enter amount' : !ok ? 'No route' : lifi && quoting ? 'Finding a route…' : 'Review transfer'
  return (
    <Page title={`Top up ${card.name}`} back={back} footer={<Btn primary title={title} disabled={!mainnet || busy || !!waiting || !ok || !recipient || (lifi && (!quote || !!quote.blocked)) || activeRow(s)?.kind === 'watch'} onPress={go} />}>
      {late ? <Note level={Date.now() < p.closes! ? 'warn' : 'block'} text={late} /> : null}
      <View style={[st.well, { paddingVertical: 14, gap: 10, borderRadius: 20 }]}>
        <Dim>Amount, $</Dim>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 48 }}>
          <T w="dot" style={{ fontSize: 32, letterSpacing: -1.4, color: usd ? C.text : C.text3 }}>
            $
          </T>
          <TextInput value={usd} onChangeText={(v) => setUsd(v.replace(',', '.').replace(/[^\d.]/g, ''))} placeholder="0" placeholderTextColor={C.text3} keyboardType="decimal-pad" selectionColor="rgba(215,25,33,0.35)" cursorColor={C.text} style={{ flex: 1, padding: 0, fontSize: 32, letterSpacing: -1, color: C.text, fontFamily: F.dot }} />
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {QUICK.map((q) => (
            <Pressable key={q} onPress={() => setUsd(String(q))} style={({ pressed }) => [{ paddingHorizontal: 16, height: 34, borderRadius: 17, backgroundColor: usd === String(q) ? C.raise2 : 'transparent', borderWidth: 1, borderColor: C.line2, alignItems: 'center', justifyContent: 'center' }, pressed && { opacity: 0.7 }]}>
              <T w="s" style={{ fontSize: 14 }}>
                ${q}
              </T>
            </Pressable>
          ))}
        </View>
      </View>
      <Pressable onPress={() => setPick(true)} disabled={!holdings.length} style={({ pressed }) => [st.well, { paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 }, pressed && { opacity: 0.8 }]}>
        {chosen ? <TokenIcon symbol={chosen.symbol} icon={(chosen as Asset).icon} chain={chosen.chain} chainId={chosen.chainId} size={34} /> : <Icon name="card" size={22} />}
        <View style={{ flex: 1 }}>
          <Dim>Pay with</Dim>
          <T w="s">{chosen ? `${chosen.symbol}  ·  ${(chosen as Asset).chainName}` : num ? 'No coin with enough balance' : 'Enter an amount first'}</T>
        </View>
        {chosen ? <Dim>{trim(chosen.ui)}</Dim> : null}
        <Icon name="down" size={14} color={C.text2} weight="bold" />
      </Pressable>
      {ok ? (
        <View style={{ gap: 8, paddingHorizontal: 2 }}>
          {kv('Route', routeText(ok))}
          {kv('You send', `${ok.amount} ${ok.from.symbol}`)}
          {kv('Card receives', arrives)}
          {ok.kind === 'send' ? kv('Fee', 'network only, exact amount in the preview') : quote ? kv('Fees', `gas ${usdText(quote.gasUsd)}${quote.feeUsd ? ` + ${ok.kind === 'bridge' ? 'bridge' : 'service'} ${usdText(quote.feeUsd)}` : ''}`) : null}
          {quote && ok.kind === 'bridge' ? kv('Time', `${quote.toolName}, ${etaText(quote.durationSec, true)}`) : null}
          {kv('Recipient', `${recipient?.label || 'card'} · ${short(ok.deposit.address)}`)}
        </View>
      ) : null}
      {route && 'none' in route ? <Note level="warn" text={route.none} /> : null}
      {valid && !routes.length && !fromKey ? <Note level="warn" text={`No coin covers $${usd} and can reach this card's addresses. Add a card address on a network where you have money, or top up the wallet.`} /> : null}
      {ok && !ok.gas ? <Note level="warn" text={`Not enough ${cardNet(holdingNet(ok.from)!).name} native coin for the fee: the transfer will not go through`} /> : null}
      {lowOut ? <Note level="warn" text={`Less than $${p.minUsd} will arrive: ${p.name} may not credit it`} /> : null}
      {quote?.blocked ? <Note level="block" text={quote.blocked} /> : null}
      {waiting ? <Note text={waiting} /> : null}
      {error ? <Note level="block" text={error} /> : null}
    </Page>
  )
}
