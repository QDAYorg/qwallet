// QWallet for Android: the same look as the extension over the shared core. Every signature asks for a fingerprint.
import { InterTight_400Regular, InterTight_500Medium, InterTight_600SemiBold, InterTight_700Bold, useFonts } from '@expo-google-fonts/inter-tight'
import { Doto_700Bold } from '@expo-google-fonts/doto'
import { GeistMono_500Medium } from '@expo-google-fonts/geist-mono'
import * as Clipboard from 'expo-clipboard'
import { StatusBar } from 'expo-status-bar'
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import * as LocalAuth from 'expo-local-authentication'
import { ActivityIndicator, AppState, BackHandler, Image, PanResponder, Pressable, RefreshControl, ScrollView, TextInput, View } from 'react-native'
import { splitHome } from '@qwallet/core/holdings'
import { HOME_DEFI_TTL, useDefi } from './src/defi-data'
import { prefetchEntries, useCostBasis } from './src/costbasis'
import { profitOf } from '@qwallet/core/positions/costbasis'
import { DeFiTab as DeFi, DefiEntry, defiBack, type DefiActs, type DefiView } from './src/defi-ui'
import { allChains, chainsFor } from '@qwallet/core/evm/chains'
import { chartKey, priceHistory, storedHistories, type ChartRange } from '@qwallet/core/prices'
import { cachedChart, chartNote, freshChart, recordTotal, walletId, type KV, type Line as ValueLine } from '@qwallet/core/portfolio'
import AsyncStorage from '@react-native-async-storage/async-storage'
import Svg, { Circle, Defs, Line, LinearGradient, Path, Stop } from 'react-native-svg'
import { Browser, SiteIcon } from './src/browser'
import { openInApp, setLinkOpener } from './src/links'
import { appVersion, checkUpdate, installUpdate, useUpdate } from './src/update'
import { UpdateBanner } from './src/update-ui'
import { BridgeNote, SwapScreen, swapFromKey, swappable } from './src/evmswap'
import { CardEditScreen, CardTab, CardTopUpScreen, type CardSheet } from './src/card-ui'
import { disconnectSite } from './src/dapp'
import { ApprovalsScreen } from './src/approvals'
import { NameLine, prepareSendNamed, useRecipientName } from './src/names'
import { HiddenTokensRow, TokensScreen } from './src/tokens-ui'
import { DEMO, DEMO_ASSETS, DEMO_JOURNAL } from './src/demo'
import { useForeground, useLiveBalances } from './src/live'
import { AboutExtras, ScreenGuard } from './src/about-extra'
import { Action, Actions, Backdrop, Btn, C, F, Metal, sc, setScale, st, chainLogo, Groups, Hairline, Icon, Input, logo, Mark, Networks, Note, PAD, Qr, T, Toggle, TokenIcon, Dropdown, useKeyboardInset, type IconName } from './src/ui'
import { activityText, cardStatus, connectedAgo, isSeedIndex, mergeActivity, type ChainTx } from '@qwallet/core'
import { AddWallet, ReadOnlyLine, WalletMenu, hasWallet, walletMeta, walletNumber } from './src/accounts'
import { KindBadge, Words } from './src/parts'
import { StakeEntry, Staking } from './src/staking'
import { StakeHubEntry, StakeNetEntries, StakeNetScreen } from './src/stakenet'
import { SavingsEntry, SavingsScreen } from './src/savings'
import { PerpsEntry, PerpsScreen } from './src/perps'
import { QuantumTab } from './src/quantum'
import type { SavingsRequest } from '@qwallet/core/savings/catalog'
import { stakeNetOfAsset, type StakeNet, type StakeRequest } from '@qwallet/core/stake/view'
import { NftEntry, NftScreen } from './src/nfts'
import { activeRow, balancesOwner, cachedHistory, movedAssets, peekHistory, refreshHistory, solExplorer } from './src/wallet'
import { Updating } from './src/cached-view'
import { addAccount, addCustomChain, setSolRpc, addMissingAddresses, addressFor, cachedBalances, onJournal, hideAccount, renameAccount, selectAccount, airdrop, balances, biometricsReady, checkTo, confirm, createEntropy, entropyOf, load, prepareSend, prepareSwap, quoteSwap, resetWallet, searchTokens, swapLists, revealWords, saveSeed, update, wordsOf, type Asset, type Preview, type Store } from './src/wallet'

/** The message to show for a failure; a fingerprint prompt the user closed is not an error and shows nothing.
 *  "отмен" matches the cancel message of an Android set to Russian. */
const err = (e: unknown) => {
  const m = String((e as Error)?.message || e)
  return /cancel|отмен|negative button|user_cancel|authentication was cancel/i.test(m) ? '' : m
}
const short = (a?: string) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '')
const trim = (ui: string) => (ui.includes('.') ? ui.replace(/(\.\d{0,6})\d*$/, '$1').replace(/\.$/, '') : ui)
const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const keyOf = (a: Asset) => a.chain + (a.chainId || '') + a.id

/** One receive address per key family; all EVM networks share one address. */
const ADDRESS_KINDS = [
  { key: 'sol', name: 'Solana', logo: 'solana', hint: 'Only coins and tokens on Solana' },
  { key: 'evm', name: 'Ethereum and EVM networks', logo: 'ethereum', hint: 'One address for Ethereum, BNB Chain, Base, Arbitrum, Polygon, Optimism, Avalanche, HyperEVM, Gnosis and your own networks' },
  { key: 'btc', name: 'Bitcoin', logo: 'bitcoin', hint: 'Bitcoin only. Native SegWit address (bc1…)' },
  { key: 'tron', name: 'Tron', logo: 'tron', hint: 'TRX and TRC-20 tokens, such as USDT' },
  { key: 'ton', name: 'TON', logo: 'ton', hint: 'TON and jettons, such as USDT' },
  { key: 'zec', name: 'Zcash', logo: 'zcash', hint: 'Transparent t1… address only: the wallet does not support shielded z- and u-addresses' }
] as const
type AddressKey = (typeof ADDRESS_KINDS)[number]['key']
const addrOf = (s: Store, k: AddressKey) => addressFor(s, ({ sol: 'solana', evm: 'evm', btc: 'bitcoin', tron: 'tron', ton: 'ton', zec: 'zcash' } as const)[k])
const PLACEHOLDER: Record<string, string> = { solana: 'Solana address', evm: '0x… address', bitcoin: 'bc1… address', tron: 'T… address', ton: 'UQ… or EQ… address', zcash: 't1… or tex1… address' }

export default function App() {
  const [fonts] = useFonts({ InterTight_400Regular, InterTight_500Medium, InterTight_600SemiBold, InterTight_700Bold, Doto_700Bold, GeistMono_500Medium })
  const [s, setS] = useState<Store | null>(null)
  const [locked, setLocked] = useState(true)
  const away = useRef(0)
  const reload = () => load().then(setS)
  useEffect(() => {
    void reload()
    return onJournal(() => void reload())
  }, [])
  // app lock: the fingerprint is asked when the app opens, and on return after the chosen time away
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'background') away.current = Date.now()
      if (st === 'active' && away.current) {
        void load().then((x) => {
          const m = x.settings.appLock
          if (hasWallet(x) && m >= 0 && Date.now() - away.current >= m * 60_000) setLocked(true)
        })
      }
    })
    return () => sub.remove()
  }, [])
  if (s) setScale(s.settings.uiScale)
  const needLock = !!s && hasWallet(s) && s.settings.appLock >= 0 && locked
  return (
    <Backdrop>
      <StatusBar style="dark" />
      <View style={{ flex: 1, paddingTop: 38 }}>{!fonts || !s ? null : !hasWallet(s) ? <Onboarding onDone={() => (setLocked(false), reload())} /> : needLock ? <LockScreen onOpen={() => setLocked(false)} /> : <ScreenGuard><Home s={s} reload={reload} /></ScreenGuard>}</View>
    </Backdrop>
  )
}

/** Fingerprint gate for the app (Settings → App lock). */
function LockScreen({ onOpen }: { onOpen: () => void }) {
  const [error, setError] = useState('')
  const open = () =>
    LocalAuth.authenticateAsync({ promptMessage: 'Open QWallet', cancelLabel: 'Cancel' }).then(
      (r) => (r.success ? onOpen() : setError(r.error === 'user_cancel' ? '' : 'That did not work. Try again')),
      (e) => setError(err(e))
    )
  useEffect(() => {
    void open()
  }, [])
  return (
    <View style={{ flex: 1, paddingHorizontal: PAD, paddingBottom: 26 }}>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 18 }}>
        <Mark size={88} />
        <T w="s" style={{ fontSize: 26, letterSpacing: -0.6 }}>
          Wallet locked
        </T>
        {error ? <Note level="block" text={error} /> : null}
      </View>
      <Btn primary icon="finger" title="Unlock with fingerprint" onPress={open} />
    </View>
  )
}

/* ---------------- layout pieces ---------------- */
function Header({ title, back, right }: { title?: string; back?: () => void; right?: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: PAD - 8, height: 56 }}>
      {back ? (
        <Pressable onPress={back} hitSlop={10} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="back" size={22} color={C.text2} />
        </Pressable>
      ) : (
        <View style={{ width: 8 }} />
      )}
      <T w="dot" numberOfLines={1} style={{ flex: 1, fontSize: 23, letterSpacing: -0.8 }}>
        {title || ''}
      </T>
      {right}
    </View>
  )
}
/**
 * The Android back button runs `fn` while the calling screen is shown (the newest screen wins). The handler is added
 * once, when the screen mounts, and reads the latest `fn`: re-adding it on every render would put a parent (Home,
 * which renders often) after its open screen (Settings' own pages), and the parent would win. Without `fn` the press
 * goes on to the screen under it.
 */
function useBack(fn?: () => void) {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => (ref.current ? (ref.current(), true) : false))
    return () => sub.remove()
  }, [])
}

/** A full screen: header, scrolling body, buttons pinned at the bottom. */
function Screen({ title, back, children, footer }: { title?: string; back?: () => void; children: ReactNode; footer?: ReactNode }) {
  useBack(back)
  const kb = useKeyboardInset()
  return (
    <View style={{ flex: 1, paddingBottom: kb }}>
      <Header title={title} back={back} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: PAD, paddingBottom: 20, gap: 16 }} keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
      {footer ? <View style={{ paddingHorizontal: PAD, paddingBottom: kb ? 12 : 26, paddingTop: 8, gap: 10 }}>{footer}</View> : null}
    </View>
  )
}
const Muted = ({ children }: { children: ReactNode }) => <T style={{ color: C.text2, fontSize: 14.5, lineHeight: 21 }}>{children}</T>
const Dim = ({ children, style }: { children: ReactNode; style?: any }) => <T style={[{ color: C.text3, fontSize: 13 }, style]}>{children}</T>
function Row({ children, onPress, first }: { children: ReactNode; onPress?: () => void; first?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 13 }, !first && { borderTopWidth: 1, borderColor: C.line }, pressed && { opacity: 0.7 }]}>
      {children}
    </Pressable>
  )
}

/* ---------------- onboarding ---------------- */
function Onboarding({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<'start' | 'create' | 'import'>('start')
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    void biometricsReady().then(setProblem)
  }, [])
  if (mode === 'create') return <Create onDone={onDone} back={() => setMode('start')} />
  if (mode === 'import') return <Import onDone={onDone} back={() => setMode('start')} />
  return (
    <View style={{ flex: 1, paddingHorizontal: PAD, paddingBottom: 26 }}>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 }}>
        <Mark size={96} />
        <T w="dot" style={{ fontSize: 40, letterSpacing: -1.6, marginTop: 6 }}>
          QWallet
        </T>
        <T style={{ color: C.text2, fontSize: 15, lineHeight: 22, textAlign: 'center', maxWidth: 320 }}>One wallet for Solana, Ethereum, Bitcoin, Tron, TON and EVM networks. Your key is kept in secure storage on the phone and opens with your fingerprint.</T>
        <Networks />
      </View>
      <View style={{ gap: 10 }}>
        {problem ? <Note level="block" text={problem} /> : null}
        <Btn primary title="Create wallet" disabled={!!problem} onPress={() => setMode('create')} />
        <Btn title="Restore with recovery phrase" disabled={!!problem} onPress={() => setMode('import')} />
        <Dim style={{ textAlign: 'center', marginTop: 6 }}>Opens on mainnet. Test networks are in settings.</Dim>
      </View>
    </View>
  )
}

function Create({ onDone, back }: { onDone: () => void; back: () => void }) {
  const entropy = useMemo(() => createEntropy(), [])
  const list = useMemo(() => wordsOf(entropy), [entropy])
  const ask = useMemo(() => [...Array(24).keys()].sort(() => Math.random() - 0.5).slice(0, 3).sort((a, b) => a - b), [])
  const [step, setStep] = useState<'words' | 'check'>('words')
  const [answers, setAnswers] = useState(['', '', ''])
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  // one press copies the phrase; the clipboard is wiped after a minute and once the wallet is saved
  const wipeClipboard = () => void Clipboard.setStringAsync('').catch(() => undefined)
  const copyPhrase = () =>
    Clipboard.setStringAsync(list.join(' ')).then(() => {
      setCopied(true)
      setTimeout(wipeClipboard, 60_000)
    })
  if (step === 'words')
    return (
      <Screen title="Recovery phrase" back={back} footer={<Btn primary title="I saved the phrase" onPress={() => setStep('check')} />}>
        <Muted>Write the words down in order, ideally on paper. Whoever knows these words owns the money.</Muted>
        <View style={{ gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Dim>{list.length} words</Dim>
            <Pressable hitSlop={12} onPress={copyPhrase} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Icon name={copied ? 'check' : 'copy'} size={16} color={copied ? C.text : C.text} weight={copied ? 'bold' : 'regular'} />
              <T w="s" style={{ fontSize: 13.5 }}>
                {copied ? 'Copied' : 'Copy phrase'}
              </T>
            </Pressable>
          </View>
          <Words list={list} />
        </View>
        {copied ? <Dim>The clipboard clears in a minute. Do not paste the phrase into messengers, email or cloud notes.</Dim> : null}
      </Screen>
    )
  const finish = async () => {
    if (!ask.every((k, i) => answers[i].trim().toLowerCase() === list[k])) return setError('A word does not match. Check your paper')
    try {
      await saveSeed(entropy, false)
      if (copied) wipeClipboard()
      onDone()
    } catch (e) {
      setError(err(e))
    }
  }
  return (
    <Screen title="Check your backup" back={() => setStep('words')} footer={<Btn primary icon="finger" title="Save with fingerprint" onPress={finish} />}>
      <Muted>Enter three words from your paper.</Muted>
      {ask.map((k, i) => (
        <View key={k} style={{ gap: 8 }}>
          <Dim>Word {k + 1}</Dim>
          <Input value={answers[i]} onChangeText={(t) => setAnswers(answers.map((a, j) => (j === i ? t : a)))} />
        </View>
      ))}
      {error ? <Note level="block" text={error} /> : null}
    </Screen>
  )
}

function Import({ onDone, back }: { onDone: () => void; back: () => void }) {
  const [phrase, setPhrase] = useState('')
  const [error, setError] = useState('')
  const n = phrase.trim() ? phrase.trim().split(/\s+/).length : 0
  const go = async () => {
    try {
      await saveSeed(entropyOf(phrase), true)
      onDone()
    } catch (e) {
      setError(err(e))
    }
  }
  return (
    <Screen title="Restore with phrase" back={back} footer={<Btn primary icon="finger" title="Save with fingerprint" disabled={n !== 12 && n !== 24} onPress={go} />}>
      <Input multiline style={{ height: 140, paddingTop: 14, textAlignVertical: 'top', lineHeight: 22 }} placeholder="12 or 24 words separated by spaces" value={phrase} onChangeText={setPhrase} />
      <Dim>Words: {n}</Dim>
      <Note level="warn" text="A phrase from another wallet opens its money on this phone too. If you can, create a new wallet instead." />
      {error ? <Note level="block" text={error} /> : null}
    </Screen>
  )
}

/* ---------------- home ---------------- */
type Tab = 'home' | 'defi' | 'quantum' | 'card' | 'browser' | 'activity' | 'settings'
const TABS: [Tab, string, IconName][] = [
  ['home', 'Home', 'home'],
  ['defi', 'DeFi', 'layers'],
  ['quantum', 'Quantum', 'atom'],
  ['card', 'Card', 'card'],
  ['browser', 'Browser', 'globe'],
  ['activity', 'History', 'clock']
]
/** the pull-to-refresh spinner stays this long at most: slower networks go on under the small sign */
const PULL_MS = 1500
type Sheet = null | { kind: 'send'; asset?: Asset; lock?: boolean } | { kind: 'receive'; key?: AddressKey } | { kind: 'swap'; from?: string } | { kind: 'book' } | { kind: 'accounts' } | { kind: 'token'; asset: Asset } | { kind: 'stake'; net?: StakeNet; hub?: boolean } | { kind: 'stakeHub' } | { kind: 'savings' } | { kind: 'perps' } | { kind: 'nfts' } | CardSheet

function Home({ s, reload }: { s: Store; reload: () => void }) {
  const [tab, setTab] = useState<Tab>('home')
  // updates live in Settings; a found one only marks the Settings tab with a dot
  const upd = useUpdate()
  const [assets, setAssets] = useState<Asset[] | null>(null)
  const [error, setError] = useState('')
  const [sheet, setSheet] = useState<Sheet>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  // a two-step staking operation: the step that follows the preview being confirmed, handed back to its screen
  const stakeNext = useRef<{ id: string; next: StakeRequest } | null>(null)
  const [stakeAfter, setStakeAfter] = useState<{ id: string; next: StakeRequest } | null>(null)
  // the same for savings: an approval before the deposit, an unwrap after the withdrawal
  const savingsNext = useRef<{ id: string; next: SavingsRequest } | null>(null)
  const [savingsAfter, setSavingsAfter] = useState<{ id: string; next: SavingsRequest } | null>(null)
  const [pulling, setPulling] = useState(false)
  const [showSpam, setShowSpam] = useState(false)
  const [defiKey, setDefiKey] = useState(0)
  const [histKey, setHistKey] = useState(0)
  // the browser stays loaded once opened, so its tabs keep their pages while the user is elsewhere
  const [browserOn, setBrowserOn] = useState(false)
  const browserBack = useRef<(() => boolean) | null>(null)
  const browserRoot = useRef<(() => void) | null>(null)
  // the DeFi tab's open screen (a protocol, a position): kept here, so the token's own screens and the protocol's
  // site (the browser tab) return to it
  const [defiView, setDefiView] = useState<DefiView>(null)
  // the Settings tab pressed again: back to its first page
  const [settingsRoot, setSettingsRoot] = useState(0)
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  useEffect(() => void (tab === 'browser' && setBrowserOn(true)), [tab])
  useBack(!sheet && !preview && tab !== 'home' ? () => void ((tab === 'browser' && browserBack.current?.()) || (tab === 'defi' && defiView ? setDefiView(defiBack(defiView)) : setTab('home'))) : undefined)
  /** A tab pressed: it opens; pressed again while it is open, it goes back to its first page (the browser to its start page, its tabs stay open) and to the top. */
  const pressTab = (k: Tab) => {
    if (k !== tab) return setTab(k)
    if (k === 'browser') return browserRoot.current?.()
    setSheet(null)
    if (k === 'defi') setDefiView(null)
    if (k === 'settings') setSettingsRoot((n) => n + 1)
    scroll.current?.scrollTo({ y: 0, animated: true })
  }
  // the tab's content starts at the top when a DeFi screen opens or closes
  useEffect(() => void (tab === 'defi' && scroll.current?.scrollTo({ y: 0, animated: false })), [defiView])
  // Explorer links from any screen (src/links.ts) open in the browser tab; back from the page returns to that screen.
  // After an operation ("Sent") it is the operation's screen: a two-step stake goes on to its second step there.
  const [link, setLink] = useState<{ url: string; back: () => void } | null>(null)
  useEffect(
    () =>
      setLinkOpener((url) => {
        const from = { tab, sheet }
        setSheet(null)
        setTab('browser')
        setLink({ url, back: () => (setTab(from.tab), setSheet(from.sheet)) })
      }),
    [tab, sheet]
  )
  // whose balances `assets` are (a wallet switch keeps the old list for a moment) and whether every network has
  // answered for them (the day's real total for the chart is recorded only then)
  const own = useMemo(() => {
    const bo = balancesOwner(s)
    return `${bo.id}:${bo.mode}`
  }, [s.sol, s.evm, s.extra, s.settings.mainnet])
  const ownRef = useRef(own)
  ownRef.current = own
  const [owner, setOwner] = useState('')
  const [ready, setReady] = useState('')
  // balances are being refreshed: the small sign by the «Wallet» heading
  const [updating, setUpdating] = useState(false)
  const inFlight = useRef(0)
  // a finger held on the chart scrubs it, and the page stops scrolling until it lifts
  const [scrub, setScrub] = useState(false)
  /**
   * The last balances at once, then each network's as it answers. Answers for a wallet or network mode that is no
   * longer on screen are dropped.
   */
  const loadBalances = (): Promise<void> => {
    setError('')
    if (DEMO) return (setAssets(DEMO_ASSETS), setOwner(own), setReady(own), Promise.resolve())
    const me = own
    const mine = () => ownRef.current === me
    let fresh = false
    void cachedBalances(s).then((c) => !fresh && c && mine() && (setAssets(c), setOwner(me)))
    inFlight.current++
    setUpdating(true)
    const show = (a: Asset[]) => {
      if (!mine()) return false
      fresh = true
      setAssets(a)
      setOwner(me)
      return true
    }
    return balances(s, { onUpdate: show })
      .then(
        (a) => void (show(a) && setReady(me)),
        (e) => void (mine() && setError(err(e)))
      )
      .finally(() => void (--inFlight.current || setUpdating(false)))
  }
  const refresh = () => void loadBalances()
  // pull down: fresh balances, history statuses and DeFi positions. The spinner says the pull was taken and
  // goes after PULL_MS at most; networks slower than that keep updating the list under the small sign.
  const pullRefresh = () => {
    setPulling(true)
    setDefiKey((k) => k + 1)
    setHistKey((k) => k + 1)
    void reload()
    const stop = setTimeout(() => setPulling(false), PULL_MS)
    void loadBalances().finally(() => (clearTimeout(stop), setPulling(false)))
  }
  useEffect(refresh, [own, s.journal[0]?.status])
  // the kept history is read into memory early, so the tab opens on it without waiting
  useEffect(() => void (!DEMO && s.sol && cachedHistory(s)), [s.sol, s.settings.mainnet])
  useLiveBalances(s, !DEMO && tab === 'home' && !sheet && !preview, assets, setAssets, refresh)
  // entry prices worked out in the background once the balances are in (core/positions/costbasis.ts)
  useEffect(() => {
    if (assets?.length) void prefetchEntries(s, assets)
  }, [assets])
  // DeFi's last positions: which coins Home leaves to the DeFi tab, and their value in the total
  const defiSt = useDefi(s, s.settings.mainnet || DEMO ? HOME_DEFI_TTL : null, false)
  const split = useMemo(() => splitHome(assets || [], defiSt.v, { mainnet: s.settings.mainnet || DEMO }), [assets, defiSt.v, s.settings.mainnet])
  // the chart draws the wallet's coins by their price history and DeFi flat at today's value, ending at the total
  const chartAssets = useMemo(() => (assets ? [...split.base, ...split.other, ...(split.defiUsd > 0 ? [{ chain: 'defi', id: 'defi', symbol: 'DeFi', decimals: 0, amount: '0', ui: '0', chainName: 'DeFi', usd: split.defiUsd } as unknown as Asset] : [])] : null), [assets, split])
  // a DeFi token in the wallet that the stored positions do not know yet (a fresh savings deposit after a restart,
  // say) and that has no price of its own counts $0 until the positions are read again: read them now, once a minute at most
  const unvalued = split.loose.filter((x) => !(x.usd > 0)).map((x) => x.key).join(',')
  const looseAsked = useRef(0)
  useEffect(() => {
    if (!unvalued || defiSt.updating || Date.now() - looseAsked.current < 60_000) return
    looseAsked.current = Date.now()
    defiSt.refresh()
  }, [unvalued, defiSt.updating])
  // a watched address: no key, so nothing to send or swap
  const watching = activeRow(s)?.kind === 'watch'
  /** What a DeFi position's token can do: the same screens as a coin on Home. */
  const defiActs: DefiActs = {
    token: (a) => setSheet({ kind: 'token', asset: a }),
    send: watching ? undefined : (a) => setSheet({ kind: 'send', asset: a, lock: true }),
    swap: (a) => (swappable(a) && !watching ? () => setSheet({ kind: 'swap', from: swapFromKey(a) }) : undefined)
  }
  if (preview)
    return (
      <Confirm
        p={preview}
        done={() => {
          setPreview(null)
          // the staking screens of the other networks stay open: their next step (if any) starts there
          if (sheet?.kind === 'stake' && sheet.net && sheet.net !== 'sol') {
            if (stakeNext.current?.id === preview.id) setStakeAfter(stakeNext.current)
            stakeNext.current = null
          } else if (sheet?.kind === 'savings') {
            if (savingsNext.current?.id === preview.id) setSavingsAfter(savingsNext.current)
            savingsNext.current = null
          } else setSheet(null)
          reload()
        }}
      />
    )
  if (sheet?.kind === 'token')
    return (
      <TokenScreen
        s={s}
        a={sheet.asset}
        back={() => setSheet(null)}
        send={watching ? undefined : () => setSheet({ kind: 'send', asset: sheet.asset, lock: true })}
        receive={() => setSheet({ kind: 'receive', key: keyForChain(sheet.asset.chain) })}
        swap={swappable(sheet.asset) && !watching ? () => setSheet({ kind: 'swap', from: swapFromKey(sheet.asset) }) : undefined}
        stake={stakeNetOfAsset(sheet.asset, s.settings.mainnet) ? () => setSheet({ kind: 'stake', net: stakeNetOfAsset(sheet.asset, s.settings.mainnet) }) : undefined}
      />
    )
  if (sheet?.kind === 'send') return <Send s={s} assets={assets || []} initial={sheet.asset} lock={sheet.lock} back={() => setSheet(null)} onPreview={setPreview} />
  if (sheet?.kind === 'receive') return <Receive s={s} initial={sheet.key} back={() => setSheet(null)} reload={reload} />
  if (sheet?.kind === 'swap') return <SwapScreen s={s} assets={assets || []} initialFrom={sheet.from} back={() => (setSheet(null), reload())} ui={{ Screen, Row, Dim, AmountBox, Confirm, Dropdown }} />
  if (sheet?.kind === 'accounts') return <Accounts s={s} back={() => setSheet(null)} reload={reload} />
  if (sheet?.kind === 'stakeHub')
    return (
      <Screen title="Staking" back={() => setSheet(null)}>
        <View>
          <StakeEntry s={s} open={() => setSheet({ kind: 'stake', hub: true })} />
          <StakeNetEntries s={s} open={(net) => setSheet({ kind: 'stake', net, hub: true })} />
        </View>
      </Screen>
    )
  // a network's staking opened from the "Staking" list goes back to that list
  const stakeBack = () => setSheet(sheet?.kind === 'stake' && sheet.hub ? { kind: 'stakeHub' } : null)
  if (sheet?.kind === 'stake')
    return sheet.net && sheet.net !== 'sol' ? (
      <StakeNetScreen s={s} net={sheet.net} back={stakeBack} onPreview={(p, next) => ((stakeNext.current = next ? { id: p.id, next } : null), setPreview(p))} after={stakeAfter} clearAfter={() => setStakeAfter(null)} />
    ) : (
      <Staking s={s} back={stakeBack} onPreview={setPreview} />
    )
  if (sheet?.kind === 'savings') return <SavingsScreen s={s} assets={assets || []} back={() => setSheet(null)} onPreview={(p, next) => ((savingsNext.current = next ? { id: p.id, next } : null), setPreview(p))} after={savingsAfter} clearAfter={() => setSavingsAfter(null)} />
  if (sheet?.kind === 'perps') return <PerpsScreen s={s} assets={assets || []} back={() => setSheet(null)} />
  if (sheet?.kind === 'nfts') return <NftScreen s={s} back={() => setSheet(null)} />
  if (sheet?.kind === 'cardEdit') return <CardEditScreen s={s} provider={sheet.provider} id={sheet.id} del={sheet.del} back={() => setSheet(null)} reload={reload} />
  if (sheet?.kind === 'cardTop') return <CardTopUpScreen s={s} assets={assets || []} id={sheet.id} back={() => (setSheet(null), reload())} Confirm={Confirm} />
  if (sheet?.kind === 'book')
    return (
      <ScrollView contentContainerStyle={{ paddingHorizontal: PAD, paddingTop: 14, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
        <Settings s={s} reload={reload} start="book" onBack={() => setSheet(null)} />
      </ScrollView>
    )
  // the whole wallet: base money, other tokens and DeFi, each coin once
  const total = split.totalUsd
  const spam = (assets || []).filter((a) => a.spam && BigInt(a.amount) > 0n)
  const visible = (a: Asset) => !(s.settings.hideSmall && a.usd !== undefined && a.usd < 1) && (showSpam || !a.spam)
  const baseShown = split.base.filter(visible)
  const otherShown = split.other.filter(visible)
  const empty = !!assets && !baseShown.length && !otherShown.length && !split.defi.length && !defiSt.v?.positions.length
  const mainnet = s.settings.mainnet || DEMO
  const coin = (a: Asset) => (
    <Pressable key={keyOf(a)} onPress={() => setSheet({ kind: 'token', asset: a })} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 11 }, a.spam && { opacity: 0.5 }, pressed && { opacity: 0.7 }]}>
      <TokenIcon symbol={a.symbol} icon={a.icon} chain={a.chain} chainId={a.chainId} />
      <View style={{ flex: 1 }}>
        <T w="mono" numberOfLines={1} style={{ fontSize: 14.5, letterSpacing: 0.3 }}>
          {a.symbol}
          {a.chainName !== a.symbol ? (
            <T w="m" style={{ fontSize: 12.5, color: C.text3 }}>
              {'  '}
              {a.chainName}
            </T>
          ) : null}
        </T>
        <Dim>
          {trim(a.ui)} {a.symbol}
        </Dim>
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        {a.usd !== undefined ? (
          <>
            <T w="dot" style={{ fontSize: 19, letterSpacing: -0.6 }}>
              ${money(a.usd)}
            </T>
            <Change usd={a.usd} pct={a.change24h} />
          </>
        ) : (
          <T w="s" style={{ fontSize: 15.5 }}>
            {trim(a.ui)}
          </T>
        )}
      </View>
    </Pressable>
  )
  return (
    <View style={{ flex: 1 }}>
      {/* the browser tab gives the page this room: no wallet header there */}
      {tab !== 'browser' ? (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: PAD, height: 56 }}>
        <Pressable onPress={() => setSheet({ kind: 'accounts' })} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View>
            <Avatar n={activeRow(s) ? walletNumber(activeRow(s)!) : (s.active ?? 0)} kind={activeRow(s)?.kind} />
          </View>
          <T w="dot" numberOfLines={1} style={{ fontSize: 20, letterSpacing: -0.6, flexShrink: 1 }}>
            {s.accounts?.find((x) => x.index === (s.active ?? 0))?.name || 'Wallet 1'}
          </T>
          <Icon name="down" size={14} color={C.text2} weight="bold" />
        </Pressable>
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: DEMO ? C.warn : mainnet ? C.red : C.text3 }} />
        <T w="mono" style={{ color: DEMO ? C.warn : mainnet ? C.text2 : C.text3, fontSize: 11, letterSpacing: 0.9, textTransform: 'uppercase' }}>
          {DEMO ? 'Demo' : mainnet ? 'Mainnet' : 'Testnets'}
        </T>
        {/* Settings is not in the tab bar (six tabs fit a phone): the gear here, with the update dot */}
        <Pressable onPress={() => pressTab('settings')} hitSlop={10} style={{ width: 36, height: 36, marginRight: -8, alignItems: 'center', justifyContent: 'center' }}>
          <View>
            <Icon name="gear" size={22} color={tab === 'settings' ? C.text : C.text2} weight={tab === 'settings' ? 'fill' : 'regular'} />
          </View>
          {upd.state.phase !== 'none' ? <View style={{ position: 'absolute', top: 5, right: 5, width: 8, height: 8, borderRadius: 4, backgroundColor: C.text, borderWidth: 1.5, borderColor: C.bg }} /> : null}
        </Pressable>
      </View>
      ) : null}
      {browserOn || tab === 'browser' ? (
        <View style={{ flex: 1, display: tab === 'browser' ? 'flex' : 'none' }}>
          <Browser s={s} reload={reload} visible={tab === 'browser'} attention={() => setTab('browser')} backRef={browserBack} rootRef={browserRoot} link={link} linkTaken={() => setLink(null)} />
        </View>
      ) : null}
      {tab === 'browser' ? null : (
      <ScrollView
        ref={scroll}
        scrollEnabled={!scrub}
        contentContainerStyle={{ paddingHorizontal: PAD, paddingBottom: 24, gap: 18 }}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={pullRefresh} tintColor={C.text} colors={[C.text]} progressBackgroundColor={C.raise} />}
      >
        {tab === 'home' && (
          <>
            <PortfolioHead s={s} assets={assets} chartAssets={chartAssets} mine={owner === own} total={total} ready={ready === own} addresses={() => setSheet({ kind: 'receive' })} onScrub={setScrub} />
            <Actions style={{ marginTop: 10 }}>
              {watching ? null : <Action icon="send" label="Send" onPress={() => setSheet({ kind: 'send' })} />}
              <Action icon="receive" label="Receive" onPress={() => setSheet({ kind: 'receive' })} />
              {watching || (!s.sol && !s.evm) ? null : <Action icon="swap" label="Swap" onPress={() => setSheet({ kind: 'swap' })} />}
              <Action icon="book" label="Contacts" onPress={() => setSheet({ kind: 'book' })} />
            </Actions>
            <ReadOnlyLine s={s} />
            {error ? <Note level="block" text={error} /> : null}
            {empty ? (
              <View style={{ alignItems: 'center', gap: 14, paddingVertical: 28 }}>
                <T style={{ color: C.text2, textAlign: 'center', lineHeight: 21 }}>Nothing here yet. Top up the wallet and your coins will show in this list.</T>
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <Btn small title="Show address" onPress={() => setSheet({ kind: 'receive' })} />
                  {!s.settings.mainnet && s.sol ? <Btn small title="Test SOL" onPress={() => airdrop(s).then(refresh, (e) => setError(err(e)))} /> : null}
                </View>
              </View>
            ) : (
              <View>
                {/* "Wallet": base money only; its sum, "Other tokens" and DeFi below add up to the total above */}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <T w="mono" style={{ fontSize: 11, letterSpacing: 1, color: C.text3, textTransform: 'uppercase' }}>Wallet</T>
                  {assets && mainnet ? <T w="mono" style={{ fontSize: 11, color: C.text2 }}>${money(split.baseUsd)}</T> : null}
                  <Updating on={!!assets && updating} />
                </View>
                {!assets ? <ActivityIndicator color={C.text2} style={{ paddingVertical: 20 }} /> : null}
                {baseShown.map(coin)}
                {assets && !baseShown.length ? <Dim style={{ paddingVertical: 10 }}>No native coins or stablecoins.</Dim> : null}
                {otherShown.length ? (
                  <View style={{ marginTop: 14 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                      <T w="mono" style={{ fontSize: 11, letterSpacing: 1, color: C.text3, textTransform: 'uppercase' }}>Other tokens</T>
                      <T w="mono" style={{ fontSize: 11, color: C.text2 }}>${money(split.otherUsd)}</T>
                    </View>
                    {otherShown.map(coin)}
                  </View>
                ) : null}
                <HiddenTokensRow count={spam.length} on={showSpam} toggle={() => setShowSpam(!showSpam)} />
              </View>
            )}
            {mainnet && !watching && (s.sol || s.evm) ? <SavingsEntry s={s} open={() => setSheet({ kind: 'savings' })} /> : null}
            {mainnet && s.evm ? <PerpsEntry s={s} first={watching} open={() => setSheet({ kind: 'perps' })} /> : null}
            {mainnet && (s.sol || s.evm || DEMO) ? <DefiEntry split={split} st={defiSt} open={() => (setDefiView(null), setTab('defi'))} /> : null}
            <NftEntry s={s} open={() => setSheet({ kind: 'nfts' })} />
            {assets?.some((a) => a.partial) ? <Note text="Showing SOL and popular tokens. Add your own Solana RPC in settings to see all tokens." /> : null}
          </>
        )}
        {tab === 'defi' && (
          <DeFi
            key={defiKey}
            s={s}
            pulled={defiKey}
            split={split}
            assets={assets || []}
            view={defiView}
            go={setDefiView}
            acts={defiActs}
            head={
              // one list: the scroll view's gap would split SOL from the other networks; a pull loads them again
              <View key={'stake' + defiKey}>
                {watching ? null : <SavingsEntry s={s} open={() => setSheet({ kind: 'savings' })} />}
                {s.evm ? <PerpsEntry s={s} first={watching} open={() => setSheet({ kind: 'perps' })} /> : null}
                <StakeHubEntry s={s} open={() => setSheet({ kind: 'stakeHub' })} />
              </View>
            }
          />
        )}
        {tab === 'quantum' && <QuantumTab s={s} />}
        {tab === 'card' && <CardTab s={s} open={setSheet} reload={reload} />}
        {tab === 'activity' && <Activity s={s} pull={histKey} />}
        {tab === 'settings' && <Settings s={s} reload={reload} root={settingsRoot} />}
      </ScrollView>
      )}
      <View style={{ flexDirection: 'row', borderTopWidth: 1, borderColor: C.line, paddingTop: 6, paddingBottom: 22 }}>
        {TABS.map(([k, label, icon]) => (
          <Pressable key={k} onPress={() => pressTab(k)} accessibilityRole="button" accessibilityLabel={label} style={{ flex: 1, alignItems: 'center', gap: 6, paddingTop: 10, paddingBottom: 4 }}>
            <Icon name={icon} size={25} color={tab === k ? C.text : C.text3} weight={tab === k ? 'bold' : 'regular'} />
            <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: tab === k ? C.red : 'transparent' }} />
          </Pressable>
        ))}
      </View>
    </View>
  )
}

function Receive({ s, back, initial, reload }: { s: Store; back: () => void; initial?: AddressKey; reload: () => void }) {
  const [which, setWhich] = useState<AddressKey | null>(initial ?? null)
  const [done, setDone] = useState('')
  const [adding, setAdding] = useState('')
  const kinds = ADDRESS_KINDS.filter((k) => addrOf(s, k.key))
  // wallets made before Zcash was added get its address with one fingerprint (or with the next signature)
  const missing = s.extra && isSeedIndex(s.active ?? 0) ? ADDRESS_KINDS.filter((k) => k.key === 'zec' && !addrOf(s, k.key)) : []
  const addMissing = () => {
    setAdding('…')
    addMissingAddresses().then(
      () => (setAdding(''), reload()),
      (e) => setAdding(String((e as Error)?.message || e))
    )
  }
  const copyIt = (k: string, a: string) => Clipboard.setStringAsync(a).then(() => (setDone(k), setTimeout(() => setDone(''), 1500)))
  const one = kinds.find((k) => k.key === which)
  if (one) {
    const a = addrOf(s, one.key)!
    return (
      <Screen title={one.name} back={() => (initial ? back() : setWhich(null))} footer={<Btn primary icon={done === one.key ? 'check' : 'copy'} title={done === one.key ? 'Copied' : 'Copy address'} onPress={() => copyIt(one.key, a)} />}>
        <View style={{ alignItems: 'center', paddingTop: 8 }}>
          <Qr text={a} />
          <View style={{ position: 'absolute', top: 8 + 110 - 23, width: 46, height: 46, borderRadius: 23, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
            <Image source={logo(one.logo)} style={{ width: 36, height: 36, borderRadius: 18 }} />
          </View>
        </View>
        <Groups a={a} center />
        <Dim style={{ textAlign: 'center' }}>
          {one.hint}
          {s.settings.mainnet ? '' : '. Testnets are on now'}
        </Dim>
      </Screen>
    )
  }
  return (
    <Screen title="Receive" back={back}>
      <Muted>Choose the network the money will come from.</Muted>
      <View>
        {kinds.map((k, i) => (
          <Row key={k.key} first={i === 0} onPress={() => setWhich(k.key)}>
            <Image source={logo(k.logo)} style={{ width: 38, height: 38, borderRadius: 19 }} />
            <View style={{ flex: 1 }}>
              <T w="s">{k.name}</T>
              <Dim>{short(addrOf(s, k.key))}</Dim>
            </View>
            <Pressable hitSlop={12} onPress={() => copyIt(k.key, addrOf(s, k.key)!)}>
              <Icon name={done === k.key ? 'check' : 'copy'} size={20} color={done === k.key ? C.text : C.text2} weight={done === k.key ? 'bold' : 'regular'} />
            </Pressable>
          </Row>
        ))}
        {missing.map((k) => (
          <Row key={k.key} first={!kinds.length} onPress={adding === '…' ? undefined : addMissing}>
            <Image source={logo(k.logo)} style={{ width: 38, height: 38, borderRadius: 19, opacity: 0.6 }} />
            <View style={{ flex: 1 }}>
              <T w="s">{k.name}</T>
              <Dim>{adding === '…' ? 'Waiting for fingerprint…' : adding || 'New network: tap to get an address with your fingerprint'}</Dim>
            </View>
            <Icon name="plus" size={20} color={C.text2} />
          </Row>
        ))}
      </View>
    </Screen>
  )
}

/* ---------------- 24-hour change ---------------- */
/** What 24 hours of price movement did to these holdings: dollars (at today's amounts) and percent. */
const dayDelta = (usd: number, pct: number) => usd - usd / (1 + pct / 100)
const signed = (n: number, s: string) => (Math.abs(n) < 0.005 || s === '0.0%' || s === '$0.00' ? '' : n > 0 ? '+' : '−') + s
const toneOf = (pct: number) => (Math.abs(pct) < 0.05 ? C.text3 : pct > 0 ? C.pos : C.neg)
function Change({ usd, pct }: { usd: number; pct?: number }) {
  if (pct === undefined || !Number.isFinite(pct)) return null
  const d = dayDelta(usd, pct)
  return (
    <T w="mono" style={{ fontSize: 12, color: toneOf(pct) }}>
      {signed(d, `$${money(Math.abs(d))}`)} {signed(pct, `${Math.abs(pct).toFixed(1)}%`)}
    </T>
  )
}
function DayTotal({ assets }: { assets: Asset[] }) {
  const priced = assets.filter((a) => a.usd !== undefined && a.change24h !== undefined && Number.isFinite(a.change24h))
  if (!priced.length) return null
  const now = priced.reduce((n, a) => n + a.usd!, 0)
  const d = priced.reduce((n, a) => n + dayDelta(a.usd!, a.change24h!), 0)
  const pct = now - d > 0 ? (d / (now - d)) * 100 : 0
  return (
    <T w="mono" style={{ fontSize: 12.5, color: toneOf(pct), marginTop: 6 }}>
      {signed(d, `$${money(Math.abs(d))}`)} {signed(pct, `${Math.abs(pct).toFixed(1)}%`)}
      <T w="mono" style={{ fontSize: 12.5, color: C.text3 }}> past 24h</T>
    </T>
  )
}

/* ---------------- the total and its chart ---------------- */
// the chart's store lives beside the app's own keys; the demo build keeps it in memory and writes nothing
const demoKv = new Map<string, string>()
const chartKv: KV = DEMO
  ? { get: async (k) => demoKv.get(k), set: async (k, v) => void demoKv.set(k, v) }
  : { get: (k) => AsyncStorage.getItem('qwallet.' + k), set: (k, v) => AsyncStorage.setItem('qwallet.' + k, v) }
/** the range picked last, for the rest of this run of the app */
let homeRange: ChartRange = '1d'
const pointTime = (t: number) => new Date(t * 1000).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/**
 * The wallet's value over the range. The line from the stored price histories is drawn at once, from the last
 * known balances; the histories are then brought up to date (only the points after the last stored one), while
 * the app is in the foreground, without waiting for the slowest network. The day's real total is remembered once
 * every network has answered. undefined while loading, null when there is nothing to draw.
 */
function usePortfolioLine(s: Store, assets: Asset[] | null, total: number, ready: boolean, range: ChartRange): ValueLine | null | undefined {
  const [l, setL] = useState<ValueLine | null | undefined>(undefined)
  const fg = useForeground()
  const mainnet = s.settings.mainnet || DEMO
  const wallet = DEMO ? 'demo' : walletId([s.sol, s.evm, addressFor(s, 'bitcoin'), addressFor(s, 'tron'), addressFor(s, 'ton'), addressFor(s, 'zcash')])
  useEffect(() => setL(undefined), [wallet, range])
  useEffect(() => {
    if (!mainnet) return setL(null)
    if (!assets) return
    let live = true
    let got = false
    const o = { kv: chartKv, wallet, range, assets }
    void cachedChart(o).then((x) => live && !got && x && setL(x), () => undefined)
    if (fg)
      freshChart(o).then(
        (x) => live && ((got = true), setL((prev) => x ?? prev ?? null)),
        () => live && setL((prev) => prev ?? null)
      )
    return () => void (live = false)
  }, [mainnet, wallet, range, assets, fg])
  useEffect(() => {
    if (mainnet && !DEMO && ready && assets) void recordTotal(chartKv, wallet, total)
  }, [mainnet, ready, assets, wallet])
  return l
}

/**
 * The total with its change and, edge to edge under it, the wallet's value over 1D / 7D / 30D. A finger held on
 * the line shows the value at that moment in place of the total.
 */
function PortfolioHead({ s, assets, chartAssets, mine, total, ready, addresses, onScrub }: { s: Store; assets: Asset[] | null; chartAssets: Asset[] | null; mine: boolean; total: number; ready: boolean; addresses: () => void; onScrub: (on: boolean) => void }) {
  const [range, setRange] = useState<ChartRange>(homeRange)
  const [hover, setHover] = useState<number | null>(null)
  const mainnet = s.settings.mainnet || DEMO
  const l = usePortfolioLine(s, mine ? chartAssets : null, total, ready, range)
  const pts = useMemo(() => l?.points.map((p) => ({ t: p.t, p: p.v })) ?? null, [l])
  const at = hover !== null ? pts?.[hover] : undefined
  const [whole, cents] = money(at ? at.p : total).split('.')
  // the change over the range (or up to the moment under the finger); 1D at rest keeps the 24-hour change
  const first = pts?.[0]?.p
  const d = first !== undefined ? (at ? at.p : total) - first : 0
  const pct = first ? (d / first) * 100 : 0
  const note = l ? chartNote(l, range) : ''
  return (
    <View>
      {/* the balance fills the left; the addresses of every network are a big target on the right */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 16 }}>
        <View style={{ flex: 1 }}>
          <T w="dot" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} style={{ fontSize: whole.length > 6 ? 40 : 46, letterSpacing: -2.6, lineHeight: whole.length > 6 ? 48 : 54 }}>
            ${whole}
            <T w="dot" style={{ fontSize: 22, color: C.text2, letterSpacing: -1 }}>
              .{cents}
            </T>
          </T>
          {!mainnet ? (
            <Dim style={{ marginTop: 4 }}>Testnets: coins have no value</Dim>
          ) : first !== undefined && (at || range !== '1d') ? (
            <T w="mono" numberOfLines={1} style={{ fontSize: 12.5, color: toneOf(pct), marginTop: 6 }}>
              {signed(d, `$${money(Math.abs(d))}`)} {signed(pct, `${Math.abs(pct).toFixed(1)}%`)}
              <T w="mono" style={{ fontSize: 12.5, color: C.text3 }}> {at ? pointTime(at.t) : RANGE_WORD[range]}</T>
            </T>
          ) : (
            <DayTotal assets={assets || []} />
          )}
        </View>
        <Pressable onPress={addresses} hitSlop={10} style={({ pressed }) => ({ alignItems: 'flex-end', gap: 8, paddingVertical: 6, paddingLeft: 10, opacity: pressed ? 0.7 : 1 })}>
          <Networks show={3} size={26} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
            <T w="mono" style={{ color: C.text2, fontSize: 11, letterSpacing: 0.9, textTransform: 'uppercase' }}>
              Addresses
            </T>
            <Icon name="next" size={13} color={C.text2} weight="bold" />
          </View>
        </Pressable>
      </View>
      {mainnet && l !== null ? (
        <View style={{ marginHorizontal: -PAD, marginTop: 14 }}>
          <Chart points={pts} hover={hover} onHover={setHover} height={96} minRel={0.01} hold onScrub={onScrub} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: PAD, marginTop: 6 }}>
            <T numberOfLines={1} style={{ flex: 1, fontSize: 12, color: C.text3 }}>
              {note}
            </T>
            {(['1d', '7d', '30d'] as ChartRange[]).map((r) => (
              <Pressable key={r} hitSlop={6} onPress={() => ((homeRange = r), setRange(r), setHover(null))} style={{ paddingHorizontal: 11, paddingVertical: 5, borderRadius: 9, backgroundColor: range === r ? C.raise2 : 'transparent' }}>
                <T w="s" style={{ color: range === r ? C.text : C.text3, fontSize: 13 }}>
                  {RANGE_LABEL[r]}
                </T>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  )
}

/* ---------------- wallets on one phrase ---------------- */
function Avatar({ n, size = 28, kind }: { n: number; size?: number; kind?: string }) {
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Metal r={size / 2} w={size} h={size} />
      {kind === 'imported' || kind === 'watch' ? (
        <Icon name={kind === 'watch' ? 'eye' : 'key'} size={size * 0.46} color={C.ink} weight="bold" />
      ) : (
        <T w="dot" style={{ color: C.ink, fontSize: size * 0.5 }}>
          {n + 1}
        </T>
      )}
    </View>
  )
}

function Accounts({ s, back, reload }: { s: Store; back: () => void; reload: () => void }) {
  const [menu, setMenu] = useState<number | null>(null)
  const [renaming, setRenaming] = useState<number | null>(null)
  const [name, setName] = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const [error, setError] = useState('')
  const run = (p: Promise<unknown>) => p.then(reload, (e) => setError(err(e)))
  // the new name is kept by the check button, the keyboard's Done key or leaving the field (back, or a tap elsewhere)
  const saveName = (a: { index: number; name: string }) => {
    const n = name.trim()
    setRenaming(null)
    if (n && n !== a.name) void run(renameAccount(a.index, n))
  }
  const list = s.accounts || []
  const row = (a: NonNullable<Store['accounts']>[number], i: number) => (
    <View key={a.index}>
      <Row first={i === 0} onPress={a.hidden || renaming === a.index ? undefined : () => run(selectAccount(a.index)).then(back)}>
        <Avatar n={walletNumber(a)} size={38} kind={a.kind} />
        <View style={{ flex: 1 }}>
          {renaming === a.index ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Input value={name} onChangeText={setName} autoFocus maxLength={32} style={{ height: 40 }} returnKeyType="done" onSubmitEditing={() => saveName(a)} onBlur={() => renaming === a.index && saveName(a)} />
              </View>
              <Pressable hitSlop={12} onPress={() => saveName(a)} accessibilityLabel="Save name">
                <Icon name="check" size={22} color={C.text} weight="bold" />
              </Pressable>
            </View>
          ) : (
            <>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <T w="s" numberOfLines={1} style={{ flexShrink: 1 }}>
                  {a.name}
                </T>
                <KindBadge kind={a.kind} phrase={!!a.phrase} />
              </View>
              <Dim>{walletMeta(a)}</Dim>
            </>
          )}
        </View>
        {a.index === (s.active ?? 0) ? <Icon name="check" size={18} color={C.text} weight="bold" /> : null}
        <Pressable hitSlop={12} onPress={() => setMenu(menu === a.index ? null : a.index)}>
          <Icon name="dots" size={20} weight="bold" />
        </Pressable>
      </Row>
      {menu === a.index ? <WalletMenu a={a} rename={() => (setRenaming(a.index), setName(a.name), setMenu(null))} hide={() => (setMenu(null), run(hideAccount(a.index, !a.hidden)))} reload={reload} close={() => setMenu(null)} /> : null}
    </View>
  )
  const hidden = list.filter((a) => a.hidden)
  return (
    <Screen title="Wallets" back={back} footer={<AddWallet reload={reload} back={back} />}>
      <Muted>Your main phrase restores the wallets on it anywhere. Another phrase and an imported key are stored separately, and a view-only address cannot sign.</Muted>
      <View>{list.filter((a) => !a.hidden).map(row)}</View>
      {hidden.length ? (
        <>
          <Pressable onPress={() => setShowHidden(!showHidden)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Icon name={showHidden ? 'down' : 'next'} size={16} weight="bold" />
            <T style={{ color: C.text2 }}>Hidden: {hidden.length}</T>
          </Pressable>
          {showHidden ? <View>{hidden.map(row)}</View> : null}
        </>
      ) : null}
      {error ? <Note level="block" text={error} /> : null}
    </Screen>
  )
}

/* ---------------- send ---------------- */
function Send({ s, assets, initial, lock, back, onPreview }: { s: Store; assets: Asset[]; initial?: Asset; lock?: boolean; back: () => void; onPreview: (p: Preview) => void }) {
  const usable = assets.filter((a) => BigInt(a.amount) > 0n)
  const list = usable.length ? usable : assets
  const [key, setKey] = useState(initial ? keyOf(initial) : '')
  const a = list.find((x) => keyOf(x) === key) || list[0]
  const [to, setTo] = useState('')
  const [amount, setAmountRaw] = useState('')
  const [max, setMax] = useState(false)
  const setAmount = (v: string, isMax = false) => (setAmountRaw(v), setMax(isMax))
  const [verdict, setVerdict] = useState<{ level: string; message: string } | null>(null)
  const [pick, setPick] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // a .eth / .sol / .ton name: its address is checked like a typed one
  const named = useRecipientName(s, a?.chain, to)
  const target = named.r?.address || to
  useEffect(() => {
    setVerdict(null)
    if (!a || target.trim().length < 26) return
    const h = setTimeout(() => {
      Promise.resolve(checkTo(s, a.chain as any, target.trim(), a.id === 'SOL' || a.id === 'native' ? undefined : a.id)).then((v: any) => setVerdict(v), () => undefined)
    }, 300)
    return () => clearTimeout(h)
  }, [target, key])
  if (!a)
    return (
      <Screen title="Send" back={back}>
        <Muted>Nothing to send yet: the wallet has no coins.</Muted>
      </Screen>
    )
  if (pick)
    return (
      <Screen title="What to send" back={() => setPick(false)}>
        {list.map((x, i) => (
          <Row key={keyOf(x)} first={i === 0} onPress={() => (setKey(keyOf(x)), setPick(false))}>
            <TokenIcon symbol={x.symbol} chain={x.chain} chainId={x.chainId} />
            <View style={{ flex: 1 }}>
              <T w="s">{x.symbol}</T>
              <Dim>{x.chainName}</Dim>
            </View>
            <T w="s">{trim(x.ui)}</T>
          </Row>
        ))}
      </Screen>
    )
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      onPreview(await prepareSendNamed(s, a, amount, to, max))
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }
  const book = s.book.filter((b) => b.chain === a.chain)
  const price = a.usd !== undefined && Number(a.ui) > 0 ? a.usd / Number(a.ui) : undefined
  return (
    <Screen title="Send" back={back} footer={<Btn primary title={busy ? 'Checking…' : !amount ? 'Enter amount' : !to ? 'Enter address' : verdict?.level === 'block' ? 'Cannot send to this address' : 'Continue'} disabled={busy || !to || !amount || verdict?.level === 'block' || named.busy || !!named.error} onPress={go} />}>
      <AmountBox
        label="Amount"
        value={amount}
        onChange={(v) => setAmount(v)}
        token={a}
        onToken={lock ? undefined : () => setPick(true)}
        left={price && Number(amount) ? `≈ $${money(Number(amount) * price)}` : a.chainName}
        balance={`${trim(a.ui)} ${a.symbol}`}
        onMax={() => setAmount(maxOf(a), true)}
      />
      <Input placeholder={(PLACEHOLDER[a.chain] || 'Recipient address') + (a.chain === 'evm' ? ' or .eth name' : a.chain === 'solana' ? ' or .sol' : a.chain === 'ton' ? ' or .ton' : '')} value={to} onChangeText={setTo} />
      <NameLine n={named} />
      {verdict ? <Note level={verdict.level === 'block' ? 'block' : verdict.level === 'warn' ? 'warn' : 'ok'} text={verdict.message} /> : null}
      {book.length > 0 && !to ? (
        <View>
          <Dim style={{ marginBottom: 4 }}>Contacts</Dim>
          {book.slice(0, 4).map((b, i) => (
            <Row key={b.id} first={i === 0} onPress={() => setTo(b.address)}>
              <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="book" size={17} />
              </View>
              <View style={{ flex: 1 }}>
                <T w="m">{b.label}</T>
                <Dim>{short(b.address)}</Dim>
              </View>
            </Row>
          ))}
        </View>
      ) : null}
      {error ? <Note level="block" text={error} /> : null}
    </Screen>
  )
}

/** A dark well with the amount typed right inside it, the coin on a pill to the right, details under it. */
function AmountBox({ label, value, onChange, readOnly, token, onToken, left, balance, onMax }: { label: string; value: string; onChange?: (v: string) => void; readOnly?: boolean; token?: { symbol: string; icon?: string; chain?: string; chainId?: number }; onToken?: () => void; left?: string; balance?: string; onMax?: () => void }) {
  return (
    <View style={[st.well, { paddingVertical: 14, gap: 6, borderRadius: 20 }]}>
      <Dim>{label}</Dim>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 }}>
        {readOnly ? (
          <T w="dot" numberOfLines={1} style={{ flex: 1, fontSize: 32, letterSpacing: -1.4, color: value ? C.text : C.text3 }}>
            {value || '0'}
          </T>
        ) : (
          <TextInput value={value} onChangeText={(v) => onChange?.(v.replace(',', '.'))} placeholder="0" placeholderTextColor={C.text3} keyboardType="decimal-pad" selectionColor="rgba(215,25,33,0.35)" cursorColor={C.text} style={{ flex: 1, padding: 0, fontSize: 32, letterSpacing: -1.4, color: C.text, fontFamily: F.dot }} />
        )}
        <Pressable onPress={onToken} disabled={!onToken} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5, paddingLeft: 5, paddingRight: 12, borderRadius: 22, backgroundColor: C.raise2 }, pressed && { opacity: 0.8 }]}>
          {token ? <TokenIcon symbol={token.symbol} icon={token.icon} chain={token.chain} chainId={token.chainId} size={30} /> : null}
          <T w="s" style={{ fontSize: 15 }}>
            {token?.symbol || 'Choose'}
          </T>
          {onToken ? <Icon name="down" size={14} color={C.text2} weight="bold" /> : null}
        </Pressable>
      </View>
      {left || balance ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <Dim style={{ flexShrink: 1 }}>{left || ''}</Dim>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            {balance ? <Dim>{balance}</Dim> : null}
            {onMax ? (
              <Pressable hitSlop={10} onPress={onMax}>
                <T w="s" style={{ fontSize: 13 }}>
                  Max
                </T>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  )
}
function maxOf(a: Asset) {
  const keep = a.id === 'SOL' ? 1_000_000n : a.id === 'native' ? 10n ** 15n : a.id === 'TRX' ? 2_000_000n : a.id === 'TON' ? 50_000_000n : 0n
  const v = BigInt(a.amount) > keep ? BigInt(a.amount) - keep : 0n
  const sv = v.toString().padStart(a.decimals + 1, '0')
  const frac = sv.slice(sv.length - a.decimals).replace(/0+$/, '')
  return sv.slice(0, sv.length - a.decimals) + (frac ? '.' + frac : '')
}

function Confirm({ p, done }: { p: Preview; done: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ explorer?: string } | null>(null)
  const blocked = p.level === 'block'
  if (result)
    return (
      <Screen footer={<Btn primary title="Done" onPress={done} />}>
        <View style={{ alignItems: 'center', gap: 14, paddingTop: 90 }}>
          <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: 'rgba(19,138,74,0.1)', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="check" size={34} color={C.text} weight="bold" />
          </View>
          <T w="s" style={{ fontSize: 26 }}>
            Sent
          </T>
          <T style={{ color: C.text2, textAlign: 'center' }}>The network will confirm it in a few seconds. You can see the status in History.</T>
          {result.explorer ? <Btn small icon="external" title="Open in explorer" onPress={() => (done(), openInApp(result.explorer))} /> : null}
        </View>
      </Screen>
    )
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      setResult(await confirm(p.id))
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Screen
      title={blocked ? 'Transaction blocked' : p.title}
      back={done}
      footer={
        <>
          {error ? <Note level="block" text={error} /> : null}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Btn title={blocked ? 'Close' : 'Cancel'} onPress={done} />
            </View>
            {!blocked ? (
              <View style={{ flex: 1.4 }}>
                <Btn primary icon="finger" title={busy ? 'Signing…' : 'Confirm'} disabled={busy} onPress={go} />
              </View>
            ) : null}
          </View>
        </>
      }
    >
      {p.changes.length ? (
        <View style={st.well}>
          {p.changes.map((c, i) => (
            <Row key={i} first={i === 0}>
              <TokenIcon symbol={c.symbol} icon={c.icon} size={34} badge={false} />
              <T style={{ color: C.text2, flex: 1 }}>{c.amount.startsWith('-') ? 'You send' : 'You receive'}</T>
              <View style={{ alignItems: 'flex-end' }}>
                <T w="s" style={{ fontSize: 17, color: c.amount.startsWith('-') ? C.text : C.pos }}>
                  {c.amount} {c.symbol}
                </T>
                {c.usd !== undefined ? <Dim>${money(Math.abs(c.usd))}</Dim> : null}
              </View>
            </Row>
          ))}
        </View>
      ) : null}
      <View style={[st.well, { paddingVertical: 15, gap: 12 }]}>
        <KV k="Network" v={p.network} />
        {p.to ? (
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <Dim style={{ fontSize: 14 }}>Recipient</Dim>
            <View style={{ flex: 1, gap: 2, alignItems: 'flex-end' }}>
              {p.to.label ? <T w="s">{p.to.label}</T> : null}
              {p.to.name ? <T w="s">{p.to.name}</T> : null}
              <Groups a={p.to.address} right />
            </View>
          </View>
        ) : null}
        {p.fee ? <KV k="Fee" v={p.fee} /> : null}
        {p.details?.map((d) => <KV key={d.label} k={d.label} v={d.value} />)}
        {p.rpc ? <KV k="Node (RPC)" v={p.rpc} /> : null}
      </View>
      {p.flags.map((f, i) => (
        <Note key={i} level={f.level} text={f.message} />
      ))}
    </Screen>
  )
}
const KV = ({ k, v }: { k: string; v: string }) => (
  <View style={{ flexDirection: 'row', gap: 12 }}>
    <Dim style={{ fontSize: 14 }}>{k}</Dim>
    <T style={{ flex: 1, fontSize: 14.5, textAlign: 'right' }}>{v}</T>
  </View>
)

/* ---------------- swap ---------------- */
type SwapToken = { id: string; symbol: string; decimals: number; name?: string; isVerified?: boolean; icon?: string }
const WSOL_MINT = 'So11111111111111111111111111111111111111112'
const USDC: SwapToken = { id: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', decimals: 6 }
const fmt = (x: string | number) => (Number(x) >= 1 ? trim(Number(x).toFixed(4)) : trim(String(x)))

function Swap({ s, assets, back, onPreview, initialFrom }: { s: Store; assets: Asset[]; back: () => void; onPreview: (p: Preview) => void; initialFrom?: string }) {
  const held = assets.filter((a) => a.chain === 'solana' && BigInt(a.amount) > 0n)
  const [fromId, setFromId] = useState(initialFrom || 'SOL')
  const [to, setTo] = useState<SwapToken>(USDC)
  const [amount, setAmount] = useState('')
  const [out, setOut] = useState<{ out: string; impact: number } | null>(null)
  const [quoting, setQuoting] = useState(false)
  const [pick, setPick] = useState<null | 'from' | 'to'>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const from = held.find((a) => a.id === fromId) || held[0]
  const mainnet = s.settings.mainnet || DEMO
  useEffect(() => {
    setOut(null)
    setError('')
    if (!mainnet || !from || !Number(amount)) return
    setQuoting(true)
    const h = setTimeout(() => {
      quoteSwap(s, from, to, amount)
        .then(setOut, (e) => setError(err(e)))
        .finally(() => setQuoting(false))
    }, 450)
    return () => clearTimeout(h)
  }, [amount, fromId, to.id, mainnet])
  if (pick === 'from')
    return (
      <Screen title="You pay" back={() => setPick(null)}>
        {held.map((a, i) => (
          <Row key={a.id} first={i === 0} onPress={() => (setFromId(a.id), setPick(null))}>
            <TokenIcon symbol={a.symbol} icon={a.icon} />
            <T w="s" style={{ flex: 1 }}>
              {a.symbol}
            </T>
            <T w="s">{trim(a.ui)}</T>
          </Row>
        ))}
      </Screen>
    )
  if (pick === 'to') return <TokenSearch back={() => setPick(null)} onPick={(t) => (setTo(t), setPick(null))} exclude={from?.id === 'SOL' ? WSOL_MINT : from?.id} held={held} />
  const price = from && from.usd !== undefined && Number(from.ui) > 0 ? from.usd / Number(from.ui) : undefined
  const rate = out && Number(amount) ? Number(out.out) / Number(amount) : undefined
  const flip = () => {
    const other = held.find((a) => a.id === (to.id === WSOL_MINT ? 'SOL' : to.id))
    if (!from || !other) return
    setTo({ id: from.id === 'SOL' ? WSOL_MINT : from.id, symbol: from.symbol, decimals: from.decimals, icon: from.icon })
    setFromId(other.id)
    setAmount(out?.out ? fmt(out.out) : '')
  }
  return (
    <Screen
      title="Swap"
      back={back}
      footer={
        <Btn
          primary
          title={!s.settings.mainnet ? 'Mainnet only' : busy ? 'Preparing swap…' : !Number(amount) ? 'Enter amount' : quoting ? 'Finding the best rate…' : 'Review swap'}
          disabled={!s.settings.mainnet || busy || !from || !out}
          onPress={async () => {
            setBusy(true)
            setError('')
            try {
              onPreview(await prepareSwap(s, from!, to.id, amount))
            } catch (e) {
              setError(err(e))
            } finally {
              setBusy(false)
            }
          }}
        />
      }
    >
      <View style={{ gap: 6 }}>
        <AmountBox label="You pay" value={amount} onChange={setAmount} token={from ? { symbol: from.symbol, icon: from.icon } : undefined} onToken={held.length > 1 ? () => setPick('from') : undefined} left={price && Number(amount) ? `≈ $${money(Number(amount) * price)}` : 'Solana'} balance={from ? `${trim(from.ui)} ${from.symbol}` : undefined} onMax={from ? () => setAmount(maxOf(from)) : undefined} />
        <Pressable onPress={flip} style={{ alignSelf: 'center', marginVertical: -25, zIndex: 2, width: 44, height: 44, borderRadius: 22, borderWidth: 4, borderColor: C.bg, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="flip" size={18} color={C.text} weight="bold" />
        </Pressable>
        <AmountBox label="You receive" value={out ? fmt(out.out) : quoting ? '…' : ''} readOnly token={{ symbol: to.id === WSOL_MINT ? 'SOL' : to.symbol, icon: to.icon }} onToken={() => setPick('to')} left={rate ? `1 ${from?.symbol} ≈ ${fmt(rate)} ${to.symbol}` : 'Best rate via Jupiter'} />
      </View>
      {!s.settings.mainnet ? <Note text="Jupiter works only on mainnet. You can turn it on in settings." /> : null}
      {error ? <Note level="block" text={error} /> : null}
    </Screen>
  )
}

/** What to receive: your own tokens, well-known ones, then the most-used verified ones; search by name or address. */
function TokenSearch({ back, onPick, exclude, held }: { back: () => void; onPick: (t: SwapToken) => void; exclude?: string; held: Asset[] }) {
  const [q, setQ] = useState('')
  const [lists, setLists] = useState<{ majors: SwapToken[]; top: SwapToken[] } | null>(null)
  const [found, setFound] = useState<SwapToken[] | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    setLists(null)
    swapLists().then(setLists, () => setLists({ majors: [], top: [] }))
  }, [attempt])
  useEffect(() => {
    setFound(null)
    if (!q.trim()) return
    const h = setTimeout(() => searchTokens(q.trim()).then((l) => setFound(l.slice(0, 30)), () => setFound([])), 250)
    return () => clearTimeout(h)
  }, [q])
  const mintOf = (id: string) => (id === 'SOL' ? WSOL_MINT : id)
  const mine: SwapToken[] = held.filter((a) => mintOf(a.id) !== exclude).map((a) => ({ id: mintOf(a.id), symbol: a.symbol, decimals: a.decimals, icon: a.icon, name: `${trim(a.ui)} ${a.symbol}`, isVerified: true }))
  const taken = new Set([exclude, ...mine.map((t) => t.id)])
  const row = (t: SwapToken, i: number, balance?: boolean) => (
    <Row key={t.id} first={i === 0} onPress={() => onPick(t)}>
      <TokenIcon symbol={t.id === WSOL_MINT ? 'SOL' : t.symbol} icon={t.icon} size={36} badge={false} />
      <View style={{ flex: 1 }}>
        <T w="s">{t.symbol}</T>
        <T numberOfLines={1} style={{ color: C.text3, fontSize: 13 }}>{t.name}</T>
      </View>
      {balance ? null : <Dim style={{ color: t.isVerified ? C.text3 : C.neg }}>{t.isVerified ? 'verified' : 'not verified'}</Dim>}
    </Row>
  )
  const majors = lists?.majors.filter((t) => !taken.has(t.id)) || []
  const top = lists?.top.filter((t) => !taken.has(t.id) && !lists.majors.some((m) => m.id === t.id)) || []
  return (
    <Screen title="You receive" back={back}>
      <Input placeholder="Token name, ticker or address" value={q} onChangeText={setQ} />
      {q.trim() ? (
        <View>
          {!found ? <ActivityIndicator color={C.text2} style={{ paddingVertical: 16 }} /> : null}
          {found?.length === 0 ? <Dim>Nothing found</Dim> : null}
          {found?.filter((t) => t.id !== exclude).map((t, i) => row(t, i))}
        </View>
      ) : (
        <>
          {mine.length ? (
            <View>
              <Dim>Your tokens</Dim>
              {mine.map((t, i) => row(t, i, true))}
            </View>
          ) : null}
          {!lists ? <ActivityIndicator color={C.text2} style={{ paddingVertical: 16 }} /> : null}
          {lists && !lists.majors.length && !lists.top.length ? (
            <View style={{ alignItems: 'center', gap: 12, paddingVertical: 20 }}>
              <T style={{ color: C.text2, textAlign: 'center' }}>Jupiter did not respond, so the list did not load. Search still works.</T>
              <Btn small icon="refresh" title="Retry" onPress={() => setAttempt((n) => n + 1)} />
            </View>
          ) : null}
          {majors.length ? (
            <View>
              <Dim>Top tokens</Dim>
              {majors.map((t, i) => row(t, i))}
            </View>
          ) : null}
          {top.length ? (
            <View>
              <Dim>Trending</Dim>
              {top.map((t, i) => row(t, i))}
            </View>
          ) : null}
        </>
      )}
    </Screen>
  )
}

/* ---------------- token screen ---------------- */
const keyForChain = (c: string): AddressKey => (c === 'solana' ? 'sol' : c === 'evm' ? 'evm' : c === 'bitcoin' ? 'btc' : c === 'zcash' ? 'zec' : (c as AddressKey))
const RANGE_LABEL: Record<ChartRange, string> = { '1d': '1D', '7d': '7D', '30d': '30D' }
const RANGE_WORD: Record<ChartRange, string> = { '1d': 'past 24h', '7d': 'past week', '30d': 'past month' }
const fmtPrice = (p: number) => (p >= 1000 ? p.toLocaleString('en-US', { maximumFractionDigits: 0 }) : p >= 1 ? p.toFixed(2) : p >= 0.01 ? p.toFixed(4) : p.toPrecision(3))

function explorerFor(s: Store, a: Asset): string | undefined {
  const main = s.settings.mainnet
  const contract = a.id !== 'native' && a.id !== 'SOL' && a.id !== a.symbol
  if (a.chain === 'solana') return contract ? `https://solscan.io/token/${a.id}${main ? '' : '?cluster=devnet'}` : `https://solscan.io/account/${s.sol}${main ? '' : '?cluster=devnet'}`
  if (a.chain === 'evm') {
    const c = allChains().find((x) => x.id === a.chainId)
    if (!c?.explorer) return undefined
    return contract ? `${c.explorer}/token/${a.id}?a=${s.evm}` : `${c.explorer}/address/${s.evm}`
  }
  const own = addressFor(s, a.chain)
  if (a.chain === 'bitcoin') return `https://mempool.space/${main ? '' : 'testnet4/'}address/${own}`
  if (a.chain === 'tron') return `https://${main ? '' : 'nile.'}tronscan.org/#/address/${own}`
  if (a.chain === 'ton') return `https://${main ? '' : 'testnet.'}tonviewer.com/${own}`
  if (a.chain === 'zcash') return main ? `https://blockchair.com/zcash/address/${own}` : `https://testnet.zcashexplorer.app/address/${own}`
}

/** The average entry price and the profit on the balance at today's price; nothing when the history does not add up. */
type Entry = ReturnType<typeof useCostBasis>
const priceNow = (a: Asset) => (a.usd !== undefined && Number(a.ui) > 0 ? a.usd / Number(a.ui) : undefined)
function EntryRows({ a, cb: { basis, busy } }: { a: Asset; cb: Entry }) {
  if (!basis) return busy && basis === undefined ? <KV k="Entry price" v="…" /> : null
  const price = priceNow(a)
  const p = price !== undefined ? profitOf(basis, price) : undefined
  return (
    <>
      <KV k="Entry price" v={`$${fmtPrice(basis.avg)}`} />
      {p ? (
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <Dim style={{ fontSize: 14, flex: 1 }}>Profit</Dim>
          <T w="m" style={{ fontSize: 14.5, color: toneOf(p.pct) }}>
            {signed(p.usd, `$${money(Math.abs(p.usd))}`)} {signed(p.pct, `${Math.abs(p.pct).toFixed(1)}%`)}
          </T>
        </View>
      ) : null}
    </>
  )
}

/** Each purchase behind the entry price, newest first: when, how much, at what price and how the price moved since. */
function Purchases({ a, basis }: { a: Asset; basis: Entry['basis'] }) {
  const lots = basis?.lots
  if (!lots?.length) return null
  const price = priceNow(a)
  return (
    <View style={{ marginHorizontal: PAD, marginTop: 18 }}>
      <Dim style={{ marginBottom: 6 }}>Purchases</Dim>
      <View style={[st.well, { paddingVertical: 4 }]}>
        {[...lots].reverse().map((l, i) => {
          const pct = price !== undefined && l.price > 0 ? (price / l.price - 1) * 100 : undefined
          const usd = price !== undefined ? (price - l.price) * l.qty : undefined
          return (
            <View key={l.t + ':' + i} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, borderTopWidth: i ? 1 : 0, borderColor: C.line }}>
              <View style={{ flex: 1 }}>
                <T style={{ fontSize: 14.5 }}>
                  {trim(l.qty.toFixed(l.qty >= 100 ? 2 : 6))} {a.symbol}
                </T>
                <Dim style={{ fontSize: 12.5 }}>
                  {l.open ? 'held on ' : ''}
                  {new Date(l.t * 1000).toLocaleString('en-US', { day: 'numeric', month: 'short', year: '2-digit' })} · ${money(l.qty * l.price)}
                </Dim>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <T style={{ fontSize: 14.5 }}>${fmtPrice(l.price)}</T>
                {pct !== undefined && usd !== undefined ? (
                  <T style={{ fontSize: 12.5, color: toneOf(pct) }}>
                    {signed(usd, `$${money(Math.abs(usd))}`)} {signed(pct, `${Math.abs(pct).toFixed(1)}%`)}
                  </T>
                ) : null}
              </View>
            </View>
          )
        })}
      </View>
    </View>
  )
}

function TokenScreen({ s, a, back, send, receive, swap, stake }: { s: Store; a: Asset; back: () => void; send?: () => void; receive: () => void; swap?: () => void; stake?: () => void }) {
  const cb = useCostBasis(s, a)
  const [range, setRange] = useState<ChartRange>('1d')
  const [points, setPoints] = useState<{ t: number; p: number }[] | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [copied, setCopied] = useState(false)
  useBack(back)
  const llama = a.chain === 'evm' ? allChains().find((c) => c.id === a.chainId)?.llama : undefined
  const key = chartKey(a, llama)
  useEffect(() => {
    setPoints(null)
    setHover(null)
    if (!key) return setPoints([])
    let live = true
    let got = false
    // the kept history at once, then the points after it
    void storedHistories([key], range, { kv: chartKv }).then((h) => live && !got && h[key] && setPoints(h[key]), () => undefined)
    priceHistory(key, range, { kv: chartKv }).then(
      (p) => live && ((got = true), setPoints(p)),
      () => live && setPoints((x) => x ?? [])
    )
    return () => void (live = false)
  }, [key, range])
  const priceNow = points?.length ? points[points.length - 1].p : a.usd !== undefined && Number(a.ui) > 0 ? a.usd / Number(a.ui) : undefined
  const shown = hover !== null && points?.[hover] ? points[hover] : null
  const first = points?.[0]?.p
  const at = shown?.p ?? priceNow
  const pct = first && at !== undefined ? ((at - first) / first) * 100 : undefined
  const contract = a.id !== 'native' && a.id !== 'SOL' && a.id !== a.symbol ? a.id : undefined
  const link = explorerFor(s, a)
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: PAD - 8, height: 56 }}>
        <Pressable onPress={back} hitSlop={10} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="back" size={22} color={C.text2} />
        </Pressable>
        <TokenIcon symbol={a.symbol} icon={a.icon} chain={a.chain} chainId={a.chainId} size={28} />
        <T w="s" style={{ fontSize: 17 }}>
          {a.symbol}
          {a.chainName !== a.symbol ? <T style={{ fontSize: 13, color: C.text3 }}>{'  ' + a.chainName}</T> : null}
        </T>
      </View>
      <ScrollView contentContainerStyle={{ paddingBottom: 30, gap: 16 }}>
        <View style={{ paddingHorizontal: PAD, paddingTop: 6 }}>
          <T w="dot" style={{ fontSize: 36, letterSpacing: -1.6 }}>
            {at !== undefined ? `$${fmtPrice(at)}` : '—'}
          </T>
          {pct !== undefined && Number.isFinite(pct) ? (
            <T w="mono" style={{ fontSize: 13, color: toneOf(pct), marginTop: 2 }}>
              {signed(pct, `${Math.abs(pct).toFixed(2)}%`)}{' '}
              <T w="mono" style={{ fontSize: 13, color: C.text3 }}>{shown ? new Date(shown.t * 1000).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : RANGE_WORD[range]}</T>
            </T>
          ) : null}
        </View>
        <Chart points={points} onHover={setHover} hover={hover} />
        <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: PAD }}>
          {(['1d', '7d', '30d'] as ChartRange[]).map((r) => (
            <Pressable key={r} onPress={() => setRange(r)} style={{ flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 12, backgroundColor: range === r ? C.raise2 : 'transparent' }}>
              <T w="s" style={{ color: range === r ? C.text : C.text3, fontSize: 14 }}>
                {RANGE_LABEL[r]}
              </T>
            </Pressable>
          ))}
        </View>
        <Actions style={{ paddingHorizontal: PAD, marginTop: 4 }}>
          {send ? <Action icon="send" label="Send" onPress={send} /> : null}
          <Action icon="receive" label="Receive" onPress={receive} />
          {swap ? <Action icon="swap" label="Swap" onPress={swap} /> : null}
          {stake ? <Action icon="layers" label="Staking" onPress={stake} /> : null}
          {link ? <Action icon="external" label="Explorer" onPress={() => openInApp(link)} /> : null}
        </Actions>
        <View style={[st.well, { marginHorizontal: PAD, paddingVertical: 15, gap: 12 }]}>
          <KV k="Balance" v={`${trim(a.ui)} ${a.symbol}`} />
          {a.usd !== undefined ? <KV k="Value" v={`$${money(a.usd)}`} /> : null}
          {a.usd !== undefined && a.change24h !== undefined ? (
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <Dim style={{ fontSize: 14, flex: 1 }}>24h change</Dim>
              <Change usd={a.usd} pct={a.change24h} />
            </View>
          ) : null}
          <EntryRows a={a} cb={cb} />
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
            <Dim style={{ fontSize: 14, flex: 1 }}>Network</Dim>
            {logo(chainLogo(a.chain, a.chainId)) ? <Image source={logo(chainLogo(a.chain, a.chainId))} style={{ width: 16, height: 16, borderRadius: 8 }} /> : null}
            <T style={{ fontSize: 14.5 }}>{a.chainName}</T>
          </View>
          {contract ? (
            <Pressable onPress={() => Clipboard.setStringAsync(contract).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))} style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
              <Dim style={{ fontSize: 14, flex: 1 }}>Contract</Dim>
              <T style={{ fontSize: 14.5 }}>{short(contract)}</T>
              <Icon name={copied ? 'check' : 'copy'} size={15} color={copied ? C.text : C.text2} />
            </Pressable>
          ) : null}
        </View>
        <Purchases a={a} basis={cb.basis} />
      </ScrollView>
    </View>
  )
}

/** Index of the point nearest to the fraction `f` (0…1) of the time span; points are placed by their time. */
function nearestAt(points: { t: number }[], f: number) {
  const t0 = points[0].t
  const span = points[points.length - 1].t - t0
  if (!(span > 0)) return Math.max(0, Math.min(points.length - 1, Math.round(f * (points.length - 1))))
  const t = t0 + Math.max(0, Math.min(1, f)) * span
  let best = 0
  for (let i = 1; i < points.length; i++) if (Math.abs(points[i].t - t) < Math.abs(points[best].t - t)) best = i
  return best
}

/**
 * Price line with a soft fill; touching shows the price at that moment. With `hold` (the chart on Home, inside the
 * scrolling page) a quick swipe still scrolls the page: only a finger held still for a moment starts scrubbing,
 * and `onScrub` tells the page to stop scrolling until it lifts. `minRel` keeps a tiny move from filling the height.
 */
function Chart({ points, hover, onHover, height = 170, minRel = 0, hold, onScrub }: { points: { t: number; p: number }[] | null; hover: number | null; onHover: (i: number | null) => void; height?: number; minRel?: number; hold?: boolean; onScrub?: (on: boolean) => void }) {
  const [w, setW] = useState(0)
  const H = height
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scrubbing = useRef(false)
  const lastX = useRef(0)
  const end = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    if (scrubbing.current) onScrub?.(false)
    scrubbing.current = false
    onHover(null)
  }
  useEffect(() => end, [])
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => !hold,
        // on Home the page may still take the touch over (a scroll) until the hold starts
        onShouldBlockNativeResponder: () => !hold,
        onPanResponderTerminationRequest: () => !!hold && !scrubbing.current,
        onPanResponderGrant: (e) => {
          lastX.current = e.nativeEvent.locationX
          if (!hold) return pick(lastX.current)
          timer.current = setTimeout(() => {
            timer.current = null
            scrubbing.current = true
            onScrub?.(true)
            pick(lastX.current)
          }, 220)
        },
        onPanResponderMove: (e, g) => {
          lastX.current = e.nativeEvent.locationX
          if (!hold || scrubbing.current) return pick(lastX.current)
          // moved before the hold: a swipe, not a look at the chart
          if (timer.current && (Math.abs(g.dx) > 8 || Math.abs(g.dy) > 8)) (clearTimeout(timer.current), (timer.current = null))
        },
        onPanResponderRelease: end,
        onPanResponderTerminate: end
      }),
    [w, points, hold]
  )
  function pick(x: number) {
    if (!points || points.length < 2 || !w) return
    onHover(nearestAt(points, x / w))
  }
  if (!points) return hold ? <View style={{ height: H }} /> : <View style={{ height: H, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={C.text3} /></View>
  if (points.length < 2)
    return (
      <View style={{ height: H, alignItems: 'center', justifyContent: 'center' }}>
        <Dim>No price history for this token</Dim>
      </View>
    )
  const ps = points.map((x) => x.p)
  const lo = Math.min(...ps)
  const hi = Math.max(...ps)
  const pad = (hi - lo) * 0.08 + Math.max(0, hi * minRel - (hi - lo)) / 2 || hi * 0.01 || 1
  // a dot-matrix chart: columns of small squares, the top one in the colour of the change
  const STEP = 6
  const cols = Math.max(8, Math.floor(w / STEP))
  const rows = Math.max(6, Math.floor(H / STEP))
  const ox = (w - cols * STEP) / 2
  const level = (p: number) => Math.max(1, Math.min(rows, Math.round(((p - (lo - pad)) / (hi - lo + 2 * pad)) * rows)))
  const at = Array.from({ length: cols }, (_, c) => nearestAt(points, cols === 1 ? 0 : c / (cols - 1)))
  const up = points[points.length - 1].p >= points[0].p
  const color = up ? C.pos : C.neg
  const hc = hover === null ? -1 : at.findIndex((i, c) => i === hover && (c === cols - 1 || at[c + 1] !== hover))
  const d = 3.4
  let faint = ''
  let top = ''
  let col = ''
  at.forEach((i, c) => {
    const n = level(points[i].p)
    const x = (ox + c * STEP + (STEP - d) / 2).toFixed(1)
    for (let r = 0; r < n; r++) {
      const sq = `M${x} ${(H - (r + 1) * STEP + (STEP - d) / 2).toFixed(1)}h${d}v${d}h-${d}z`
      if (r === n - 1) top += sq
      else if (c === hc) col += sq
      else faint += sq
    }
  })
  return (
    <View onLayout={(e) => setW(e.nativeEvent.layout.width)} style={{ height: H }} {...pan.panHandlers}>
      {w ? (
        <Svg width={w} height={H}>
          <Path d={faint} fill={C.text} opacity={0.09} />
          {col ? <Path d={col} fill={C.text} opacity={0.55} /> : null}
          <Path d={top} fill={color} />
        </Svg>
      ) : null}
    </View>
  )
}

/** In-app confirmation in the wallet's own style (instead of the system dialog). */
function Ask({ title, text, yes, no, onYes, onNo }: { title: string; text: string; yes: string; no: string; onYes: () => void; onNo: () => void }) {
  return (
    <View style={{ gap: 14, paddingTop: 8 }}>
      <T w="s" style={{ fontSize: 26, letterSpacing: -0.6 }}>
        {title}
      </T>
      <Muted>{text}</Muted>
      <View style={{ gap: 10, marginTop: 8 }}>
        <Btn danger title={yes} onPress={onYes} />
        <Btn title={no} onPress={onNo} />
      </View>
    </View>
  )
}

/** Network of an address by its format: 0x…, bc1/tb1/1/3…, T… (34), UQ/EQ… (48), t1/t3/tm/t2/tex1…, otherwise Solana. */
function chainOfAddress(a: string): 'solana' | 'evm' | 'bitcoin' | 'tron' | 'ton' | 'zcash' {
  if (/^0x/i.test(a)) return 'evm'
  if (/^t[13m2][1-9A-HJ-NP-Za-km-z]{33}$/.test(a) || /^tex(test)?1[02-9ac-hj-np-z]{38}$/i.test(a)) return 'zcash'
  if (/^(bc1|tb1)[a-z0-9]{8,}$/i.test(a) || /^[123mn][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a)) return 'bitcoin'
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) return 'tron'
  if (/^[UEk0][Qf][A-Za-z0-9_-]{46}$/.test(a) || /^-?[01]:[0-9a-fA-F]{64}$/.test(a)) return 'ton'
  return 'solana'
}

/* ---------------- activity and settings ---------------- */
const STATUS: Record<string, string> = { sent: 'pending', confirmed: 'done', failed: 'failed', expired: 'expired' }
/** The journal (what this wallet signed here) with the Solana transactions read from the chain: what each was, what
 *  moved and which site asked for it. The list kept from last time draws at once; new transactions come in behind it. */
function Activity({ s, pull }: { s: Store; pull: number }) {
  const journal = DEMO ? DEMO_JOURNAL : s.journal.filter((j) => (j.account ?? 0) === (s.active ?? 0))
  const [chain, setChain] = useState<ChainTx[]>(() => (DEMO ? [] : peekHistory(s) || []))
  const [loading, setLoading] = useState(false)
  // a pull-down refresh reads the chain now; opening the tab reads it at most every 20 s
  const pulled = useRef(pull)
  useEffect(() => {
    if (DEMO) return
    let live = true
    const force = pull !== pulled.current
    pulled.current = pull
    setChain(peekHistory(s) || [])
    void cachedHistory(s).then((c) => live && setChain(c))
    setLoading(true)
    refreshHistory(s, force)
      .then((c) => live && setChain(c), () => undefined)
      .finally(() => live && setLoading(false))
    return () => void (live = false)
  }, [s.active, s.sol, s.settings.mainnet, pull])
  const rows = mergeActivity(journal, chain)
  const solNet = s.settings.mainnet ? 'Solana' : 'Solana Devnet'
  if (!rows.length)
    return loading ? (
      <ActivityIndicator color={C.text2} style={{ paddingVertical: 40 }} />
    ) : (
      <View style={{ alignItems: 'center', gap: 14, paddingVertical: 50 }}>
        <Icon name="clock" size={30} color={C.text3} />
        <T style={{ color: C.text2, textAlign: 'center' }}>Your transfers and swaps will show here.</T>
      </View>
    )
  return (
    <View style={{ paddingTop: 4 }}>
      {rows.map(({ key, j, c }, i) => {
        const text = activityText(j, c)
        const assets = j?.assets?.length ? j.assets : c ? movedAssets(c.changes) : undefined
        const status = j ? j.status : c!.status
        // a card top-up: "in transit", then "on card" once the transfer to its deposit address is confirmed
        const cs = j?.kind === 'card' ? cardStatus(j) : null
        const explorer = j ? j.explorer : solExplorer(s.settings, c!.id)
        const t = j ? j.t : c!.t
        return (
          <Row key={key} first={i === 0} onPress={explorer ? () => openInApp(explorer) : undefined}>
            {assets?.length === 2 ? (
              <View style={{ width: sc(40), height: sc(40) }}>
                <TokenIcon symbol={assets[0].symbol} icon={assets[0].icon} size={28} badge={false} />
                <View style={{ position: 'absolute', right: 0, bottom: 0, borderRadius: 20, borderWidth: 2, borderColor: C.bg }}>
                  <TokenIcon symbol={assets[1].symbol} icon={assets[1].icon} size={26} badge={false} />
                </View>
              </View>
            ) : assets?.length === 1 ? (
              <TokenIcon symbol={assets[0].symbol} icon={assets[0].icon} chain={assets[0].chain} chainId={assets[0].chainId} size={38} />
            ) : (
              <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name={j?.kind === 'card' ? 'card' : j?.kind === 'swap' ? 'swap' : j?.kind === 'dapp' || j?.origin || c?.protocol ? 'globe' : 'send'} size={18} />
              </View>
            )}
            <View style={{ flex: 1 }}>
              <T w="m" numberOfLines={1}>
                {text.title}
              </T>
              {text.flow ? (
                <T numberOfLines={1} style={{ color: C.text2, fontSize: 13.5 }}>
                  {text.flow}
                </T>
              ) : null}
              <Dim>
                {new Date(t).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}, {j ? j.network : solNet}
                {text.site ? ` · ${text.site}` : ''}
                {j ? <BridgeNote j={j} /> : null}
                {j?.error ? `. ${j.error}` : ''}
              </Dim>
            </View>
            <T w="m" style={{ fontSize: 12.5, color: cs ? (cs.tone === 'pos' ? C.pos : cs.tone === 'wait' ? C.text2 : C.neg) : status === 'confirmed' ? C.text3 : status === 'sent' ? C.text2 : C.neg }}>
              {cs ? cs.text : STATUS[status]}
            </T>
          </Row>
        )
      })}
    </View>
  )
}

/** `root`: changes when the Settings tab is pressed again, which brings back the first page. */
function Settings({ s, reload, start = 'main', onBack, root = 0 }: { s: Store; reload: () => void; start?: 'main' | 'book'; onBack?: () => void; root?: number }) {
  const [view, setView] = useState<'main' | 'book' | 'words' | 'networks' | 'sites' | 'approvals' | 'tokens'>(start)
  const [words, setWords] = useState<string[] | null>(null)
  const [rpc, setRpc] = useState(s.settings.solMainRpc || '')
  const [label, setLabel] = useState('')
  const [addr, setAddr] = useState('')
  const [error, setError] = useState('')
  const [ask, setAsk] = useState<null | 'mainnet' | 'reset'>(null)
  const pressed = useRef(root)
  useEffect(() => {
    if (pressed.current === root) return
    pressed.current = root
    setView(start)
    setWords(null)
    setAsk(null)
  }, [root])
  const [zoom, setZoom] = useState<number | null>(null)
  const upd = useUpdate()
  const [ver, setVer] = useState('')
  const [checking, setChecking] = useState(false)
  useEffect(() => void appVersion().then((v) => setVer(v.name)), [])
  useBack(ask ? () => setAsk(null) : words ? () => setWords(null) : view === 'book' ? (onBack ? onBack : () => setView('main')) : view === 'networks' || view === 'sites' || view === 'approvals' || view === 'tokens' ? () => setView('main') : undefined)
  const set = (f: (x: Store) => void) => update(f).then(reload)
  const toggleMainnet = () =>
    s.settings.mainnet
      ? void set((x) => void (x.settings.mainnet = false))
      : s.settings.mainnetEnabled
        ? void set((x) => void (x.settings.mainnet = true))
        : setAsk('mainnet')
  if (ask === 'mainnet')
    return (
      <Ask
        title="Real money"
        text="Mainnet transfers cannot be reversed. The wallet has not had an external security audit yet, so keep only a small working amount here, and keep your recovery phrase on paper only."
        yes="Turn on mainnet"
        no="Stay on testnets"
        onYes={() => (setAsk(null), void set((x) => ((x.settings.mainnetEnabled = true), (x.settings.mainnet = true))))}
        onNo={() => setAsk(null)}
      />
    )
  if (ask === 'reset')
    return <Ask title="Remove wallet from this phone?" text="The key will be erased from the phone. You can get your money back only with the recovery phrase on paper." yes="Remove" no="Cancel" onYes={() => void resetWallet().then(reload)} onNo={() => setAsk(null)} />
  if (words)
    return (
      <View style={{ gap: 16, paddingTop: 4 }}>
        <Note level="warn" text="Make sure no one can see your screen." />
        <Words list={words} />
        <Btn title="Hide" onPress={() => setWords(null)} />
      </View>
    )
  if (view === 'book')
    return (
      <View style={{ gap: 14, paddingTop: 4 }}>
        <Pressable onPress={() => (onBack ? onBack() : setView('main'))} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Icon name="back" size={20} />
          <T w="s" style={{ fontSize: 17 }}>
            Contacts
          </T>
        </Pressable>
        <Muted>Add addresses from a trusted source, like the exchange site or the recipient, not from your transfer history.</Muted>
        <View>
          {s.book.map((b, i) => (
            <Row key={b.id} first={i === 0}>
              <TokenIcon symbol={({ solana: 'SOL', evm: 'ETH', bitcoin: 'BTC', tron: 'TRX', ton: 'TON', zcash: 'ZEC' } as const)[b.chain]} size={30} badge={false} />
              <View style={{ flex: 1 }}>
                <T w="m">{b.label}</T>
                <Dim>{short(b.address)}</Dim>
              </View>
              <Pressable hitSlop={10} onPress={() => set((x) => void (x.book = x.book.filter((y) => y.id !== b.id)))}>
                <Icon name="x" size={18} color={C.text3} />
              </Pressable>
            </Row>
          ))}
        </View>
        <Input placeholder="Name" value={label} onChangeText={setLabel} />
        <Input placeholder="Address on any network" value={addr} onChangeText={setAddr} />
        <Btn primary title="Add address" disabled={!label || !addr} onPress={() => set((x) => void x.book.push({ id: Date.now().toString(36), chain: chainOfAddress(addr.trim()), address: addr.trim(), label: label.trim() })).then(() => (setLabel(''), setAddr('')))} />
      </View>
    )
  if (view === 'networks') return <NetworksScreen s={s} reload={reload} back={() => setView('main')} />
  if (view === 'sites') return <SitesScreen s={s} reload={reload} back={() => setView('main')} />
  if (view === 'approvals') return <ApprovalsScreen s={s} back={() => setView('main')} />
  if (view === 'tokens') return <TokensScreen s={s} back={() => setView('main')} />
  const st = s.settings
  const nets = chainsFor(st.mainnet).length + 4 - st.hiddenFamilies.length
  return (
    <View style={{ gap: 20, paddingTop: 4 }}>
      <Group title="Networks">
        <Row first>
          <Icon name="globe" size={20} color={C.text3} />
          <View style={{ flex: 1 }}>
            <T w="m">Mainnet</T>
            <Dim>{st.mainnet ? 'Real money' : 'Testnets only'}</Dim>
          </View>
          <Toggle on={st.mainnet} onPress={toggleMainnet} />
        </Row>
        <Row onPress={() => setView('networks')}>
          <Icon name="network" size={20} color={C.text3} />
          <T w="m" style={{ flex: 1 }}>
            Networks and custom RPCs
          </T>
          <Dim>{nets} on</Dim>
          <Icon name="next" size={16} color={C.text3} />
        </Row>
      </Group>
      <Group title="Security">
        <Row first>
          <Icon name="lock" size={20} color={C.text3} />
          <T w="m" style={{ flex: 1 }}>
            App lock
          </T>
          <Dropdown value={st.appLock} options={[0, 1, 5, 15, 60, -1].map((m) => ({ value: m, label: m === 0 ? 'Immediately' : m === -1 ? 'Never' : m === 60 ? '1 h' : `${m} min` }))} onChange={(m) => set((x) => void (x.settings.appLock = m))} />
        </Row>
        <Row>
          <Icon name="finger" size={20} color={C.text3} />
          <View style={{ flex: 1 }}>
            <T w="m">Sign with fingerprint</T>
            <Dim>Every transaction is confirmed with your fingerprint</Dim>
          </View>
          <Icon name="check" size={18} color={C.text} weight="bold" />
        </Row>
        <Row onPress={() => setView('approvals')}>
          <Icon name="shield" size={20} color={C.text3} />
          <View style={{ flex: 1 }}>
            <T w="m">Approvals</T>
            <Dim>Who can spend your tokens on EVM networks</Dim>
          </View>
          <Icon name="next" size={16} color={C.text3} />
        </Row>
        <Row onPress={() => revealWords().then(setWords, (e) => setError(err(e)))}>
          <Icon name="key" size={20} color={C.text3} />
          <T w="m" style={{ flex: 1 }}>
            Recovery phrase
          </T>
          <Icon name="next" size={16} color={C.text3} />
        </Row>
      </Group>
      <Group title="Sites">
        <Row first onPress={() => setView('sites')}>
          <Icon name="plug" size={20} color={C.text3} />
          <T w="m" style={{ flex: 1 }}>
            Connected sites
          </T>
          <Dim>{Object.values(s.sites || {}).filter((v) => v.solana || v.evm).length || 'none'}</Dim>
          <Icon name="next" size={16} color={C.text3} />
        </Row>
      </Group>
      <Group title="Addresses">
        <Row first onPress={() => setView('book')}>
          <Icon name="book" size={20} color={C.text3} />
          <T w="m" style={{ flex: 1 }}>
            Contacts
          </T>
          <Dim>{s.book.length || 'none'}</Dim>
          <Icon name="next" size={16} color={C.text3} />
        </Row>
        <Row onPress={() => setView('tokens')}>
          <Icon name="plus" size={20} color={C.text3} />
          <T w="m" style={{ flex: 1 }}>
            Custom tokens
          </T>
          <Dim>by address</Dim>
          <Icon name="next" size={16} color={C.text3} />
        </Row>
      </Group>
      <Group title="Appearance">
        <View style={{ paddingVertical: 13, gap: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <Icon name="zoom" size={20} color={C.text3} />
            <T w="m" style={{ flex: 1 }}>
              Scale
            </T>
            <T w="s">{Math.round((zoom ?? st.uiScale) * 100)}%</T>
          </View>
          <Slider min={1} max={1.4} step={0.05} value={st.uiScale} onSlide={setZoom} onChange={(z) => (setZoom(null), set((x) => void (x.settings.uiScale = z)))} />
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Dim style={{ fontSize: 11.5 }}>100%</Dim>
            <Dim style={{ fontSize: 11.5 }}>120%</Dim>
            <Dim style={{ fontSize: 11.5 }}>140%</Dim>
          </View>
        </View>
        <Row>
          <Icon name="eyeOff" size={20} color={C.text3} />
          <View style={{ flex: 1 }}>
            <T w="m">Hide small balances</T>
            <Dim>Coins worth under $1</Dim>
          </View>
          <Toggle on={st.hideSmall} onPress={() => set((x) => void (x.settings.hideSmall = !x.settings.hideSmall))} />
        </Row>
      </Group>
      <Group title="About">
        <Row first>
          <Icon name="info" size={20} color={C.text3} />
          <T w="m" style={{ flex: 1 }}>
            Version
          </T>
          <Dim>QWallet {ver}</Dim>
        </Row>
        {upd.on ? (
          // updates are checked and installed here; the found version and its button show right under the row
          <Row onPress={() => (upd.state.phase === 'none' || upd.state.phase === 'ready' ? (setChecking(true), void checkUpdate(true).finally(() => setChecking(false))) : undefined)}>
            <Icon name="download" size={20} color={C.text3} />
            <T w="m" style={{ flex: 1 }}>
              Check for updates
            </T>
            {checking ? <ActivityIndicator size="small" color={C.text2} /> : null}
            <Dim>{checking ? 'Checking…' : upd.state.phase !== 'none' ? `${upd.state.info.version} available` : upd.state.error ? 'Could not check' : 'Up to date'}</Dim>
          </Row>
        ) : null}
        {upd.on && upd.state.phase !== 'none' ? (
          <View style={{ paddingBottom: 10 }}>
            <UpdateBanner inSettings />
          </View>
        ) : null}
        <AboutExtras />
        <Row onPress={() => setAsk('reset')}>
          <Icon name="trash" size={20} color={C.neg} />
          <T w="m" style={{ flex: 1, color: C.neg }}>
            Remove wallet from this phone
          </T>
        </Row>
      </Group>
      {error ? <Note level="block" text={error} /> : null}
      <Dim style={{ textAlign: 'center' }}>The key is stored only on this phone</Dim>
    </View>
  )
}

/** Sites that can see the wallet's address, with their logo, since when, and a way to cut each one off. */
function SitesScreen({ s, reload, back }: { s: Store; reload: () => void; back: () => void }) {
  const list = Object.entries(s.sites || {})
    .filter(([, v]) => v.solana || v.evm)
    .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
  return (
    <View style={{ gap: 14, paddingTop: 4 }}>
      <Pressable onPress={back} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Icon name="back" size={20} />
        <T w="s" style={{ fontSize: 17 }}>
          Connected sites
        </T>
      </Pressable>
      <Muted>A connected site sees the address of the selected wallet and can ask for signatures. You still confirm each signature with your fingerprint.</Muted>
      {list.length ? (
        <View>
          {list.map(([o, v], i) => (
            <Row key={o} first={i === 0}>
              <SiteIcon site={{ name: o, url: o }} size={34} />
              <View style={{ flex: 1 }}>
                <T w="m" numberOfLines={1}>
                  {o.replace(/^https:\/\//, '')}
                </T>
                <Dim>{[[v.solana && 'Solana', v.evm && 'EVM'].filter(Boolean).join(' and '), connectedAgo(v.at)].filter(Boolean).join(' · ')}</Dim>
              </View>
              <Btn small title="Disconnect" onPress={() => void disconnectSite(o).then(reload)} />
            </Row>
          ))}
        </View>
      ) : (
        <Dim>No sites connected yet. You can connect the wallet in the Browser tab.</Dim>
      )}
      {list.length > 1 ? <Btn title="Disconnect all" onPress={() => void Promise.all(list.map(([o]) => disconnectSite(o))).then(reload)} /> : null}
    </View>
  )
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <View>
    <Dim style={{ marginBottom: 2 }}>{title}</Dim>
    {children}
  </View>
)

/** Own dropdown (the system picker cannot be styled): the value with a caret, the options open in a panel under it. */
/** Own slider: drag or tap the track; the value is applied when the finger lifts (the screen rescales then). */
function Slider({ min, max, step, value, onSlide, onChange }: { min: number; max: number; step: number; value: number; onSlide: (v: number) => void; onChange: (v: number) => void }) {
  const [w, setW] = useState(0)
  const [v, setV] = useState(value)
  const cur = useRef(value)
  useEffect(() => ((cur.current = value), setV(value)), [value])
  const at = (x: number) => {
    const raw = min + Math.min(1, Math.max(0, x / Math.max(1, w))) * (max - min)
    const snapped = Math.round(Math.round((raw - min) / step) * step * 100 + min * 100) / 100
    cur.current = snapped
    setV(snapped)
    onSlide(snapped)
  }
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => at(e.nativeEvent.locationX),
        onPanResponderMove: (e) => at(e.nativeEvent.locationX),
        onPanResponderRelease: () => onChange(cur.current)
      }),
    [w]
  )
  const p = (v - min) / (max - min)
  const thumb = 24
  return (
    <View onLayout={(e) => setW(e.nativeEvent.layout.width)} style={{ height: 32, justifyContent: 'center' }} {...pan.panHandlers}>
      <View pointerEvents="none" style={{ height: 4, borderRadius: 2, backgroundColor: C.raise2 }}>
        <View style={{ width: `${p * 100}%`, height: 4, borderRadius: 2, backgroundColor: C.text }} />
      </View>
      <View pointerEvents="none" style={{ position: 'absolute', left: Math.max(0, p * w - thumb / 2), width: thumb, height: thumb, borderRadius: thumb / 2, overflow: 'hidden' }}>
        <Metal r={thumb / 2} w={thumb} h={thumb} />
      </View>
    </View>
  )
}

/** Networks: switch any off (fewer requests, faster) and add own EVM networks by RPC. */
function NetworksScreen({ s, reload, back }: { s: Store; reload: () => void; back: () => void }) {
  const st = s.settings
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({ name: '', rpc: '', chainId: '', symbol: '', explorer: '', testnet: !st.mainnet })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [rpc, setRpc] = useState(st.solMainRpc || '')
  const set = (f: (x: Store) => void) => update(f).then(reload)
  const families = [
    ['solana', 'Solana'],
    ['bitcoin', 'Bitcoin'],
    ['tron', 'Tron'],
    ['ton', 'TON'],
    ['zcash', 'Zcash']
  ] as const
  const evm = allChains().filter((c) => c.testnet !== st.mainnet)
  const toggleFamily = (k: string) => set((x) => void (x.settings.hiddenFamilies = x.settings.hiddenFamilies.includes(k) ? x.settings.hiddenFamilies.filter((y) => y !== k) : [...x.settings.hiddenFamilies, k]))
  const toggleChain = (id: number) => set((x) => void (x.settings.hiddenChains = x.settings.hiddenChains.includes(id) ? x.settings.hiddenChains.filter((y) => y !== id) : [...x.settings.hiddenChains, id]))
  const add = async () => {
    setBusy(true)
    setError('')
    try {
      await addCustomChain({ ...form, chainId: form.chainId ? Number(form.chainId) : undefined })
      setAdding(false)
      setForm({ name: '', rpc: '', chainId: '', symbol: '', explorer: '', testnet: !st.mainnet })
      reload()
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <View style={{ gap: 14, paddingTop: 4 }}>
      <Pressable onPress={back} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Icon name="back" size={20} />
        <T w="s" style={{ fontSize: 17 }}>
          Networks
        </T>
      </Pressable>
      <Muted>Networks that are off are not polled, so the wallet refreshes faster. Showing {st.mainnet ? 'mainnet' : 'testnet'} networks now.</Muted>
      <View>
        {families.map(([k, name], i) => (
          <Row key={k} first={i === 0}>
            <Image source={logo(k)} style={{ width: sc(30), height: sc(30), borderRadius: sc(15) }} />
            <T w="m" style={{ flex: 1 }}>
              {name}
            </T>
            <Toggle on={!st.hiddenFamilies.includes(k)} onPress={() => toggleFamily(k)} />
          </Row>
        ))}
        {evm.map((c) => {
          const own = st.customChains.some((x) => x.id === c.id)
          const lg = logo(chainLogo('evm', c.id))
          return (
            <Row key={c.id}>
              {lg && !own ? (
                <Image source={lg} style={{ width: sc(30), height: sc(30), borderRadius: sc(15) }} />
              ) : (
                <View style={{ width: sc(30), height: sc(30), borderRadius: sc(15), backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
                  <T w="s" style={{ color: C.text2, fontSize: 13 }}>
                    {c.name.slice(0, 1)}
                  </T>
                </View>
              )}
              <View style={{ flex: 1 }}>
                <T w="m">{c.name}</T>
                <Dim>{own ? `Custom network, ${c.native}, id ${c.id}` : `${c.native}, id ${c.id}`}</Dim>
              </View>
              {own ? (
                <Pressable hitSlop={10} onPress={() => set((x) => ((x.settings.customChains = x.settings.customChains.filter((y) => y.id !== c.id)), (x.settings.hiddenChains = x.settings.hiddenChains.filter((y) => y !== c.id))))}>
                  <Icon name="trash" size={18} color={C.text3} />
                </Pressable>
              ) : null}
              <Toggle on={!st.hiddenChains.includes(c.id)} onPress={() => toggleChain(c.id)} />
            </Row>
          )
        })}
      </View>
      {st.mainnetEnabled ? (
        <View style={{ gap: 8 }}>
          <T w="m">Custom Solana RPC</T>
          <Dim>Optional. Shows all Solana tokens and positions. A free Helius key works. The node builds transaction previews, so changing it needs your fingerprint.</Dim>
          <Input value={rpc} onChangeText={setRpc} placeholder="https://…" style={{ fontSize: 14 }} />
          {rpc !== (st.solMainRpc || '') ? <Btn small icon={rpc.trim() ? 'finger' : undefined} title="Save" disabled={!!rpc && !/^https:\/\/\S+$/.test(rpc)} onPress={() => void setSolRpc(rpc).then(reload, (e) => setError(err(e)))} /> : null}
        </View>
      ) : null}
      {adding ? (
        <View style={{ gap: 10 }}>
          <T w="m">Custom EVM network</T>
          <Input placeholder="Name, such as Sonic" value={form.name} onChangeText={(v) => setForm({ ...form, name: v })} />
          <Input placeholder="RPC: https://…" value={form.rpc} onChangeText={(v) => setForm({ ...form, rpc: v })} />
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Input placeholder="Chain ID (detected automatically)" keyboardType="number-pad" value={form.chainId} onChangeText={(v) => setForm({ ...form, chainId: v.replace(/\D/g, '') })} style={{ flex: 1 }} />
            <Input placeholder="Coin" value={form.symbol} onChangeText={(v) => setForm({ ...form, symbol: v })} style={{ flex: 1 }} />
          </View>
          <Input placeholder="Explorer: https://… (optional)" value={form.explorer} onChangeText={(v) => setForm({ ...form, explorer: v })} />
          <Pressable onPress={() => setForm({ ...form, testnet: !form.testnet })} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Toggle on={form.testnet} onPress={() => setForm({ ...form, testnet: !form.testnet })} />
            <T style={{ color: C.text2 }}>This is a testnet</T>
          </Pressable>
          <Dim>The node will build the preview of every transaction on this network, so adding it needs your fingerprint.</Dim>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Btn title="Cancel" onPress={() => setAdding(false)} />
            </View>
            <View style={{ flex: 1 }}>
              <Btn primary icon="finger" title={busy ? 'Checking RPC…' : 'Add'} disabled={busy || !form.rpc} onPress={add} />
            </View>
          </View>
        </View>
      ) : (
        <Btn icon="plus" title="Add custom network" onPress={() => setAdding(true)} />
      )}
      {error ? <Note level="block" text={error} /> : null}
    </View>
  )
}
