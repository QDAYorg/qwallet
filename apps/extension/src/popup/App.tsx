// Popup and approval window of QWallet.
import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ADDRESS_KINDS, bg, short, type AddressKey, type Asset, type ChainKind, type BookEntry, type Preview, type WalletState } from '../shared'
const DeFi = lazy(() => import('./DeFi').then((m) => ({ default: m.DeFi })))
const Staking = lazy(() => import('./Staking').then((m) => ({ default: m.Staking })))
const StakeEntry = lazy(() => import('./Staking').then((m) => ({ default: m.StakeEntry })))
const StakeNetScreen = lazy(() => import('./StakeNet').then((m) => ({ default: m.StakeNetScreen })))
const StakeNetEntries = lazy(() => import('./StakeNet').then((m) => ({ default: m.StakeNetEntries })))
import { AddWallet, KindBadge, ReadOnlyLine, ShowKeyButton, avatarIcon, walletMeta } from './Wallets'
import { chainKey, Dropdown, Groups, I, logoUrl, Mark, NETWORK_LOGOS, Qr, TokenIcon } from './ui'
import { PANEL, leaveApproval } from './mode'
import { useLiveBalances, useShown } from './live'
import { CrashToggle } from './Crash'
import { Approvals, CustomTokens, HiddenTokensRow, NameLine, useRecipientName } from './Security'
import { EVM_CHAINS, chainsFor, setUserChains } from '@qwallet/core/evm/chains'
import { chartKey, priceHistory, storedHistories, type ChartRange } from '@qwallet/core/prices'
import { cachedChart, CHART_HINT, chartNote, freshChart, recordTotal, walletId, type KV, type Line } from '@qwallet/core/portfolio'
import { BridgeNote, swapFromKey, swappable } from './swapLinks'
import { activityText, mergeActivity, type ChainTx } from '@qwallet/core/activity'
import { stakeNetOfAsset, type StakeNet } from '@qwallet/core/stake/view'
import { splitHome, type HomeSplit } from '@qwallet/core/holdings'
import { defiSections, earnedTone, signedUsd } from '@qwallet/core/defi'
import type { DefiState } from '@qwallet/core/defiview'
import type { DefiActs, DefiView } from './DeFi'
import { connectedAgo, dappOf } from '@qwallet/core/dapps'
import { HOME_DEFI_TTL, useDefi } from './defi-data'
import { flakes, winterOn } from '@qwallet/core/winter'
const SwapScreen = lazy(() => import('./EvmSwap').then((m) => ({ default: m.SwapScreen })))
const NftScreen = lazy(() => import('./Nfts').then((m) => ({ default: m.NftScreen })))

const PLACEHOLDER: Record<string, string> = { solana: 'Solana address', evm: '0x… address', bitcoin: 'bc1… address', tron: 'T… address', ton: 'UQ… or EQ… address', zcash: 't1… or tex1… address' }
const errText = (e: unknown) => String((e as Error)?.message || e)
const trim = (ui: string) => (ui.includes('.') ? ui.replace(/(\.\d{0,6})\d*$/, '$1').replace(/\.$/, '') : ui)
/** Short form for amounts: 4 decimals above 1, up to 6 below. */
const fmt = (x: string | number) => (Number(x) >= 1 ? trim(Number(x).toFixed(4)) : trim(String(x)))
const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

function useWallet() {
  const [s, setS] = useState<WalletState | null>(null)
  const reload = () => bg<WalletState>('state').then(setS).catch(() => undefined)
  useEffect(() => {
    void reload()
    const l = (m: any) => m?.type === 'state-changed' && void reload()
    chrome.runtime.onMessage.addListener(l)
    return () => chrome.runtime.onMessage.removeListener(l)
  }, [])
  return { s, setS, reload }
}
function useRoute() {
  const [h, setH] = useState(location.hash)
  useEffect(() => {
    const l = () => setH(location.hash)
    addEventListener('hashchange', l)
    return () => removeEventListener('hashchange', l)
  }, [])
  return h.replace(/^#\/?/, '')
}

export function App() {
  const { s, setS, reload } = useWallet()
  const route = useRoute()
  const scale = s?.settings.uiScale ?? 1
  useEffect(() => {
    document.documentElement.style.setProperty('--ui-scale', String(scale))
    try {
      localStorage.setItem('uiScale', String(scale))
    } catch {
      /* not essential */
    }
  }, [scale])
  if (!s) return <div className="app" />
  const approveId = route.startsWith('approve/') ? route.slice(8) : null
  if (approveId) return <Approve id={approveId} s={s} onUnlocked={reload} />
  if (!s.hasVault) return <Welcome onDone={setS} />
  if (!s.unlocked) return <Unlock onDone={setS} />
  return <Home s={s} reload={reload} />
}

/* ---------------- shared pieces ---------------- */
function Page({ title, back, children, footer }: { title: string; back?: () => void; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="app">
      <div className="bar">
        {back && (
          <button className="ib" onClick={back} aria-label="Back">
            {I.back()}
          </button>
        )}
        <div className="title">{title}</div>
      </div>
      <div className="scroll">{children}</div>
      {footer && <div style={{ padding: '0 16px 16px', display: 'grid', gap: 10 }}>{footer}</div>}
    </div>
  )
}
const Note = ({ level = 'info', children }: { level?: string; children: ReactNode }) => (
  <div className={`note ${level === 'block' || level === 'err' ? 'block' : level}`}>
    {level === 'ok' ? I.check(16) : level === 'info' ? I.shield(16) : I.alert(16)}
    <div>{children}</div>
  </div>
)

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const t = document.createElement('textarea')
    t.value = text
    document.body.append(t)
    t.select()
    document.execCommand('copy')
    t.remove()
  }
}

/* ---------------- onboarding ---------------- */
function Welcome({ onDone }: { onDone: (s: WalletState) => void }) {
  const [mode, setMode] = useState<'start' | 'create' | 'import'>('start')
  if (mode === 'create') return <Create onDone={onDone} back={() => setMode('start')} />
  if (mode === 'import') return <Import onDone={onDone} back={() => setMode('start')} />
  return (
    <div className="app">
      <div className="scroll" style={{ paddingTop: 28 }}>
        <div className="welcome">
          <Mark size={88} />
          <div className="big metal-text">QWallet</div>
          <div className="muted">One wallet for Solana, Ethereum, Bitcoin, Tron, TON and EVM networks. Your key stays in this browser, encrypted with your password.</div>
          <Networks />
        </div>
        <button className="btn primary" onClick={() => setMode('create')}>Create wallet</button>
        <button className="btn" onClick={() => setMode('import')}>Import recovery phrase</button>
        <div className="dim center">You start on testnets. Turn on real money in settings.</div>
      </div>
    </div>
  )
}

function Create({ onDone, back }: { onDone: (s: WalletState) => void; back: () => void }) {
  const [words, setWords] = useState<string[] | null>(null)
  const [step, setStep] = useState<'words' | 'check' | 'password'>('words')
  const [ask] = useState(() => [...Array(24).keys()].sort(() => Math.random() - 0.5).slice(0, 3).sort((a, b) => a - b))
  const [answers, setAnswers] = useState(['', '', ''])
  const [err, setErr] = useState('')
  useEffect(() => {
    void bg<{ words: string[] }>('create:start').then((r) => setWords(r.words))
  }, [])
  if (!words) return <div className="app" />
  if (step === 'words')
    return (
      <Page title="Recovery phrase" back={back} footer={<button className="btn primary" onClick={() => setStep('check')}>I saved the phrase</button>}>
        <div className="muted">Write the words down in order, ideally on paper. Anyone who knows these words owns the money.</div>
        <CopyPhrase words={words}>
          <div className="words">
            {words.map((w, i) => (
              <div className="word" key={i}>
                <b>{i + 1}</b>
                {w}
              </div>
            ))}
          </div>
        </CopyPhrase>
      </Page>
    )
  if (step === 'check')
    return (
      <Page title="Check your backup" back={() => setStep('words')} footer={<button className="btn primary" onClick={() => (ask.every((k, i) => answers[i].trim().toLowerCase() === words[k]) ? (setErr(''), setStep('password')) : setErr('A word does not match. Check your paper'))}>Next</button>}>
        <div className="muted">Enter three words from your paper.</div>
        {ask.map((k, i) => (
          <label className="field" key={k}>
            <span>Word #{k + 1}</span>
            <input className="input" value={answers[i]} autoFocus={i === 0} onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))} />
          </label>
        ))}
        {err && <Note level="block">{err}</Note>}
      </Page>
    )
  return (
    <PasswordSet
      onSubmit={async (password) => {
        const st = await bg<WalletState>('create:finish', { password })
        await clearCopiedPhrase()
        onDone(st)
      }}
      back={() => setStep('words')}
    />
  )
}

/** Copies the phrase in one press. The clipboard is wiped after a minute and once the wallet is created. */
function CopyPhrase({ words, children }: { words: string[]; children: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const go = async () => {
    await copy(words.join(' '))
    setCopied(true)
    await chrome.storage.session.set({ phraseCopied: true })
    setTimeout(() => void clearCopiedPhrase(), 60_000)
  }
  return (
    <div className="copyphrase">
      <div className="phrasebar">
        <span className="dim">{words.length} words</span>
        <button className="linkbtn" onClick={go}>
          {copied ? <span className="ok">{I.check(15, 'bold')}</span> : I.copy(15)}
          {copied ? 'Copied' : 'Copy phrase'}
        </button>
      </div>
      {children}
      {copied && <div className="dim">The clipboard clears in a minute. Do not paste the phrase into messengers, email or cloud notes.</div>}
    </div>
  )
}
async function clearCopiedPhrase() {
  const { phraseCopied } = await chrome.storage.session.get('phraseCopied')
  if (!phraseCopied) return
  await navigator.clipboard.writeText('').catch(() => undefined)
  await chrome.storage.session.remove('phraseCopied')
}

function Import({ onDone, back }: { onDone: (s: WalletState) => void; back: () => void }) {
  const [phrase, setPhrase] = useState('')
  const [next, setNext] = useState(false)
  if (next) return <PasswordSet onSubmit={async (password) => onDone(await bg('import', { words: phrase, password }))} back={() => setNext(false)} />
  const n = phrase.trim() ? phrase.trim().split(/\s+/).length : 0
  return (
    <Page title="Import phrase" back={back} footer={<button className="btn primary" disabled={n !== 12 && n !== 24} onClick={() => setNext(true)}>Next</button>}>
      <textarea className="input" rows={6} placeholder="12 or 24 words, separated by spaces" value={phrase} onChange={(e) => setPhrase(e.target.value)} spellCheck={false} autoComplete="off" />
      <div className="dim">Words: {n}</div>
      <Note level="warn">A phrase from another wallet opens its money in this browser too. If you can, create a new wallet instead.</Note>
    </Page>
  )
}

function PasswordSet({ onSubmit, back }: { onSubmit: (p: string) => Promise<void>; back: () => void }) {
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async () => {
    if (a.length < 8) return setErr('At least 8 characters. 3 or 4 random words work well')
    if (a !== b) return setErr('Passwords do not match')
    setBusy(true)
    try {
      await onSubmit(a)
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Page title="Password" back={back} footer={<button className="btn primary" disabled={busy} onClick={go}>{busy ? 'Encrypting…' : 'Done'}</button>}>
      <div className="muted">The password opens the wallet in this browser. If you forget it, you can restore the wallet from the phrase on paper.</div>
      <input className="input" type="password" placeholder="Password" value={a} onChange={(e) => setA(e.target.value)} autoFocus />
      <input className="input" type="password" placeholder="Repeat password" value={b} onChange={(e) => setB(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} />
      {err && <Note level="block">{err}</Note>}
    </Page>
  )
}

function Unlock({ onDone, compact }: { onDone: (s: WalletState) => void; compact?: boolean }) {
  const [p, setP] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    setErr('')
    try {
      onDone(await bg('unlock', { password: p }))
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const form = (
    <>
      <input className="input" type="password" placeholder="Password" value={p} onChange={(e) => setP(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} autoFocus />
      {err && <Note level="block">{err}</Note>}
      <button className="btn primary" disabled={busy || !p} onClick={go}>{busy ? 'Unlocking…' : 'Unlock wallet'}</button>
    </>
  )
  if (compact) return form
  return (
    <div className="app">
      <div className="scroll" style={{ paddingTop: 28 }}>
        <div className="welcome">
          <Mark size={88} />
          <div className="big metal-text">Welcome back</div>
        </div>
        {form}
      </div>
    </div>
  )
}

/* ---------------- home ---------------- */
type Tab = 'home' | 'defi' | 'activity' | 'settings'
type Sheet = null | { kind: 'send'; asset?: Asset; lock?: boolean } | { kind: 'receive'; key?: AddressKey } | { kind: 'swap'; from?: string } | { kind: 'book' } | { kind: 'accounts' } | { kind: 'token'; asset: Asset } | { kind: 'stake'; net?: StakeNet } | { kind: 'nfts' }

/** Where the NFT gallery keeps its last answer per wallet and mode (`:n` = how many visible, for the Home row). */
const nftCacheKey = (s: WalletState) => `nfts:${s.account}:${s.settings.mainnet ? 'main' : 'test'}`
/** The way into the NFT gallery: one row under the coins. Reads only a stored number; the gallery loads on open. */
function NftEntry({ s, open }: { s: WalletState; open: () => void }) {
  const key = nftCacheKey(s) + ':n'
  const [n, setN] = useState<number | null>(null)
  useEffect(() => void chrome.storage.local.get(key).then((r) => setN(typeof r[key] === 'number' ? (r[key] as number) : null)), [key])
  if (!s.sol && !s.evm) return null
  return (
    <div className="item" onClick={open} role="button">
      <span className="ticon" style={{ width: 38, height: 38, borderRadius: 12 }}>
        {I.images(19)}
      </span>
      <div className="grow">
        <div className="name">NFT</div>
        <div className="meta">{n ? `In gallery: ${n}` : 'Gallery for Solana and EVM networks'}</div>
      </div>
      <span style={{ color: 'var(--text-3)' }}>{I.next(14, 'bold')}</span>
    </div>
  )
}

/**
 * The way into DeFi from Home, under the wallet's coins: the logos of the largest protocols, how many positions and
 * their value (part of the total above). The positions are the last ones the DeFi tab read.
 */
function DefiEntry({ split, st, open }: { split: HomeSplit<Asset>; st: DefiState; open: () => void }) {
  const list = [...(st.v?.positions || []), ...split.loose]
  const groups = defiSections(list)
  const earned = list.filter((x) => x.earned !== undefined).reduce((n, x) => n + (x.earned || 0), 0)
  const known = list.some((x) => x.earned !== undefined)
  return (
    <div className="item" onClick={open} role="button">
      <span className={`ticon${groups.length ? ' dstack' : ''}`} style={{ width: 38, height: 38 }}>
        {groups.length
          ? groups.slice(0, 2).map((g, i) => (
              <span key={g.id} className={groups.length > 1 ? `ds${i + 1}` : undefined}>
                <TokenIcon symbol={g.name} icon={g.logo || (g.id !== 'yield-tokens' && g.id !== 'liquid-staking' ? `https://icons.llamao.fi/icons/protocols/${g.id}?w=64&h=64` : undefined)} size={groups.length > 1 ? 26 : 38} badge={false} />
              </span>
            ))
          : I.layers(19)}
      </span>
      <div className="grow">
        <div className="name">DeFi</div>
        <div className="meta">
          {list.length
            ? `${list.length} ${list.length === 1 ? 'position' : 'positions'}, ${groups.length} ${groups.length === 1 ? 'protocol' : 'protocols'}`
            : st.updating
              ? 'Looking for protocol positions…'
              : st.v
                ? 'No protocol positions'
                : 'Deposits, staking, pools'}
        </div>
      </div>
      <div className="val">
        {list.length ? (
          <>
            <b>${money(split.defiUsd)}</b>
            {known ? <span className={`chg ${earnedTone(earned)}`}>{signedUsd(earned)}</span> : null}
          </>
        ) : null}
      </div>
      <span style={{ color: 'var(--text-3)' }}>{I.next(14, 'bold')}</span>
    </div>
  )
}

function Home({ s, reload }: { s: WalletState; reload: () => void }) {
  const [tab, setTab] = useState<Tab>('home')
  const [assets, setAssets] = useState<Asset[] | null>(null)
  const [err, setErr] = useState('')
  const [sheet, setSheet] = useState<Sheet>(null)
  // the DeFi tab's open screen (a protocol, a position): kept here, so the token's own screens return to it
  const [defiView, setDefiView] = useState<DefiView>(null)
  // the Settings tab pressed again: back to its first page
  const [settingsRoot, setSettingsRoot] = useState(0)
  const scroll = useRef<HTMLDivElement>(null)
  /** A tab pressed: it opens; pressed again while it is open, it goes back to its first page and to the top. */
  const pressTab = (k: Tab) => {
    if (k !== tab) return setTab(k)
    setSheet(null)
    if (k === 'defi') setDefiView(null)
    if (k === 'settings') setSettingsRoot((n) => n + 1)
    scroll.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }
  // the tab's content starts at the top when a DeFi screen opens or closes
  useEffect(() => void (tab === 'defi' && scroll.current?.scrollTo({ top: 0 })), [defiView])
  const defiActs: DefiActs = {
    token: (a) => setSheet({ kind: 'token', asset: a }),
    send: s.kind === 'watch' ? undefined : (a) => setSheet({ kind: 'send', asset: a, lock: true }),
    swap: (a) => (swappable(a) && s.kind !== 'watch' ? () => setSheet({ kind: 'swap', from: swapFromKey(a) }) : undefined)
  }
  const [showDust, setShowDust] = useState(false)
  const [showSpam, setShowSpam] = useState(false)
  const cacheKey = `balances:${s.account}:${s.settings.mainnet ? 'main' : s.settings.localnet ? 'local' : 'test'}`
  // whose balances `assets` are (switching wallets keeps the old list on screen for a moment), and whether the
  // network has answered for them: the chart draws from its cache before that and fetches prices only after
  const [owner, setOwner] = useState('')
  const [ready, setReady] = useState('')
  const fetchBalances = () => {
    setErr('')
    let fresh = false
    // last known balances first (instant), the network answer replaces them
    void chrome.storage.local.get(cacheKey).then((r) => !fresh && r[cacheKey] && (setAssets(r[cacheKey] as Asset[]), setOwner(cacheKey)))
    return bg<Asset[]>('balances').then((a) => ((fresh = true), setAssets(a), setOwner(cacheKey), setReady(cacheKey)), (e) => setErr(errText(e)))
  }
  const load = () => void fetchBalances()
  useEffect(load, [s.account, s.settings.mainnet, s.settings.localnet, s.journal[0]?.status])
  // the background stores each network as it answers (a slow one after the refresh returned): follow that list
  useEffect(() => {
    const on = (ch: Record<string, chrome.storage.StorageChange>, area: string) => {
      const v = area === 'local' ? ch[cacheKey]?.newValue : undefined
      if (Array.isArray(v)) (setAssets(v as Asset[]), setOwner(cacheKey))
    }
    chrome.storage.onChanged.addListener(on)
    return () => chrome.storage.onChanged.removeListener(on)
  }, [cacheKey])
  // the button by the total: every network again, now
  const [refreshing, setRefreshing] = useState(false)
  const refreshNow = () => {
    if (refreshing) return
    setRefreshing(true)
    void fetchBalances().finally(() => setRefreshing(false))
  }
  useLiveBalances(s, tab === 'home' && !sheet, assets, setAssets, load)
  // DeFi's last positions: which coins Home leaves to the DeFi tab, and their value in the total
  const defiSt = useDefi(s, s.settings.mainnet ? HOME_DEFI_TTL : null, false)
  const split = useMemo(() => splitHome(assets || [], defiSt.v, { mainnet: s.settings.mainnet }), [assets, defiSt.v, s.settings.mainnet])
  // the chart draws the wallet's coins by their price history and DeFi flat at today's value, ending at the total
  const chartAssets = useMemo(() => (assets ? [...split.base, ...split.other, ...(split.defiUsd > 0 ? [{ chain: 'defi', id: 'defi', symbol: 'DeFi', decimals: 0, amount: '0', ui: '0', chainName: 'DeFi', usd: split.defiUsd } as unknown as Asset] : [])] : null), [assets, split])
  if (sheet?.kind === 'token')
    return (
      <TokenScreen
        s={s}
        a={sheet.asset}
        back={() => setSheet(null)}
        send={s.kind === 'watch' ? undefined : () => setSheet({ kind: 'send', asset: sheet.asset, lock: true })}
        receive={() => setSheet({ kind: 'receive', key: keyForChain(sheet.asset.chain) })}
        swap={swappable(sheet.asset) && s.kind !== 'watch' ? () => setSheet({ kind: 'swap', from: swapFromKey(sheet.asset) }) : undefined}
        stake={stakeNetOfAsset(sheet.asset, s.settings.mainnet) ? () => setSheet({ kind: 'stake', net: stakeNetOfAsset(sheet.asset, s.settings.mainnet) }) : undefined}
      />
    )
  if (sheet?.kind === 'send') return <Send s={s} assets={assets || []} initial={sheet.asset} lock={sheet.lock} back={() => (setSheet(null), load())} />
  if (sheet?.kind === 'receive') return <Receive s={s} initial={sheet.key} back={() => setSheet(null)} />
  if (sheet?.kind === 'swap') return <Suspense fallback={<div className="app" />}><SwapScreen s={s} assets={assets || []} initialFrom={sheet.from} back={() => (setSheet(null), load())} ui={{ Page, Note, AmountBox, Confirm, Dropdown }} /></Suspense>
  if (sheet?.kind === 'accounts') return <Accounts s={s} back={() => setSheet(null)} reload={reload} />
  if (sheet?.kind === 'nfts')
    return (
      <Suspense fallback={<div className="app" />}>
        <NftScreen s={s} back={() => setSheet(null)} cacheKey={nftCacheKey(s)} />
      </Suspense>
    )
  if (sheet?.kind === 'stake')
    return (
      <Suspense fallback={<div className="app" />}>
        {sheet.net && sheet.net !== 'sol' ? (
          <StakeNetScreen s={s} net={sheet.net} back={() => (setSheet(null), load())} confirm={(p, back, done) => <Confirm p={p} back={back} done={done} />} />
        ) : (
          <Staking s={s} back={() => (setSheet(null), load())} confirm={(p, back, done) => <Confirm p={p} back={back} done={done} />} />
        )}
      </Suspense>
    )
  if (sheet?.kind === 'book')
    return (
      <div className="app">
        <div className="scroll" style={{ paddingTop: 14 }}>
          <Book s={s} back={() => setSheet(null)} reload={reload} />
        </div>
      </div>
    )
  // the whole wallet: base money, other tokens and DeFi, each coin once
  const total = split.totalUsd
  const spam = (assets || []).filter((a) => a.spam && BigInt(a.amount) > 0n)
  const visible = (a: Asset) => !(s.settings.hideSmall && a.usd !== undefined && a.usd < 1) && (showSpam || !a.spam)
  const baseHeld = split.base.filter(visible)
  const otherHeld = split.other.filter(visible)
  // fold dust: below min(1% of the total, $1) when there are at least 3 such coins
  const isDust = (a: Asset) => a.usd !== undefined && a.usd < Math.min(total * 0.01, 1)
  const dust = [...baseHeld, ...otherHeld].filter(isDust)
  const fold = (list: Asset[]) => (dust.length >= 3 && !showDust ? list.filter((a) => !isDust(a)) : list)
  const baseShown = fold(baseHeld)
  const otherShown = fold(otherHeld)
  const empty = !!assets && !baseHeld.length && !otherHeld.length && !split.defi.length && !defiSt.v?.positions.length
  const coin = (a: Asset) => (
    <div className="item" key={a.chain + (a.chainId || '') + a.id} onClick={() => setSheet({ kind: 'token', asset: a })} style={a.spam ? { opacity: 0.5 } : undefined}>
      <TokenIcon symbol={a.symbol} icon={a.icon} chain={a.chain} chainId={a.chainId} />
      <div className="grow">
        <div className="name">
          {a.symbol} {a.chainName !== a.symbol && <span className="chainname">{a.chainName}</span>}
        </div>
        <div className="meta">
          {trim(a.ui)} {a.symbol}
        </div>
      </div>
      <div className="val">
        {a.usd !== undefined ? (
          <>
            <b>${money(a.usd)}</b>
            <Change usd={a.usd} pct={a.change24h} />
          </>
        ) : (
          <b>{trim(a.ui)}</b>
        )}
      </div>
    </div>
  )
  const winter = winterOn(s.settings.winter)
  return (
    <div className={`app${winter ? ' winter' : ''}`}>
      {winter && tab === 'home' && <Snowfall />}
      <div className="bar">
        <button className="acct" onClick={() => setSheet({ kind: 'accounts' })} title="Wallets on this phrase">
          <Avatar n={s.account} kind={s.kind} />
          <span>{s.accounts.find((a) => a.index === s.account)?.name || 'Wallet 1'}</span>
          {I.down(12, 'bold')}
        </button>
        <span className={`net${s.settings.mainnet ? ' main' : ''}`}>
          <i />
          {s.settings.mainnet ? 'Mainnet' : s.settings.localnet ? 'Local' : 'Testnets'}
        </span>
        {!PANEL && chrome.sidePanel && (
          <button className="ib" title="Open in side panel" onClick={() => void chrome.windows.getCurrent().then((w) => chrome.sidePanel.open({ windowId: w.id! })).then(() => window.close())}>
            {I.sidebar(19)}
          </button>
        )}
        <button className="ib" title="Lock" onClick={() => bg('lock').then(reload)}>
          {I.lock(19)}
        </button>
      </div>
      <div className="scroll" ref={scroll}>
        {tab === 'home' && (
          <>
            <PortfolioHead s={s} assets={assets} chartAssets={chartAssets} mine={owner === cacheKey} total={total} ready={ready === cacheKey} addresses={() => setSheet({ kind: 'receive' })} />
            <div className="actions">
              {s.kind !== 'watch' && (
              <button className="act" onClick={() => setSheet({ kind: 'send' })}>
                <span>{I.send(20, 'bold')}</span>Send
              </button>
              )}
              <button className="act" onClick={() => setSheet({ kind: 'receive' })}>
                <span>{I.receive(20, 'bold')}</span>Receive
              </button>
              {s.kind !== 'watch' && (!!s.sol || !!s.evm) && (
              <button className="act" onClick={() => setSheet({ kind: 'swap' })}>
                <span>{I.swap(20, 'bold')}</span>Swap
              </button>
              )}
              <button className="act" onClick={() => setSheet({ kind: 'book' })}>
                <span>{I.book(20, 'bold')}</span>Contacts
              </button>
            </div>
            <ReadOnlyLine s={s} />
            {err && <Note level="block">{err}</Note>}
            {empty ? (
              <div className="empty">
                <div>Nothing here yet. Top up your wallet and your coins will show up here.</div>
                <div className="row2" style={{ width: '100%' }}>
                  <button className="btn small" onClick={() => setSheet({ kind: 'receive' })}>Show address</button>
                  {!s.settings.mainnet && s.sol ? <button className="btn small" onClick={() => bg('airdrop').then(load, (e) => setErr(errText(e)))}>Test SOL</button> : <span />}
                </div>
              </div>
            ) : (
              <>
                {/* «Wallet»: base money only; its sum, «Other tokens» and DeFi below add up to the total above */}
                <div className="section srow">
                  <span>
                    Wallet{assets && s.settings.mainnet ? <span className="ssum">${money(split.baseUsd)}</span> : null}
                  </span>
                  <button className={`ib refresh${refreshing ? ' spinning' : ''}`} title="Refresh balances on all networks" aria-label="Refresh" onClick={refreshNow} disabled={refreshing}>
                    {I.refresh(16)}
                  </button>
                </div>
                <div className="list">
                  {!assets && <div className="dim" style={{ padding: 10 }}>Loading balances…</div>}
                  {baseShown.map(coin)}
                  {assets && !baseShown.length && <div className="dim" style={{ padding: '10px 0' }}>No native coins or stablecoins.</div>}
                </div>
                {otherShown.length > 0 && (
                  <>
                    <div className="section">
                      Other tokens<span className="ssum">${money(split.otherUsd)}</span>
                    </div>
                    <div className="list">{otherShown.map(coin)}</div>
                  </>
                )}
                {(dust.length >= 3 || spam.length > 0) && (
                  <div className="list">
                    {dust.length >= 3 && (
                      <button className="fold" onClick={() => setShowDust(!showDust)}>
                        <span className="ticon">{showDust ? I.x(16) : <b style={{ fontSize: 12 }}>{dust.length}</b>}</span>
                        {showDust ? 'Hide small balances' : `Small balances: ${dust.length}, under $1 each`}
                      </button>
                    )}
                    <HiddenTokensRow count={spam.length} on={showSpam} toggle={() => setShowSpam(!showSpam)} />
                  </div>
                )}
              </>
            )}
            {s.settings.mainnet && (s.sol || s.evm) && <DefiEntry split={split} st={defiSt} open={() => (setDefiView(null), setTab('defi'))} />}
            <NftEntry s={s} open={() => setSheet({ kind: 'nfts' })} />
            {assets?.some((a) => a.partial) && <Note>Showing SOL and popular tokens. Add your own Solana RPC in settings to see all tokens (a free Helius key works).</Note>}
          </>
        )}
        {tab === 'defi' && (
          <div style={{ paddingTop: 8, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 14 }}>
            <Suspense fallback={<div className="dim">Loading…</div>}>
              <DeFi
                s={s}
                split={split}
                assets={assets || []}
                view={defiView}
                go={setDefiView}
                acts={defiActs}
                head={
                  <div className="stakehub">
                    <StakeEntry s={s} open={() => setSheet({ kind: 'stake' })} />
                    <StakeNetEntries s={s} open={(net) => setSheet({ kind: 'stake', net })} />
                  </div>
                }
              />
            </Suspense>
          </div>
        )}
        {tab === 'activity' && <Activity s={s} />}
        {tab === 'settings' && <Settings s={s} reload={reload} root={settingsRoot} />}
      </div>
      <nav className="nav">
        {(
          [
            ['home', 'Home', I.home],
            ['defi', 'DeFi', I.layers],
            ['activity', 'History', I.clock],
            ['settings', 'Settings', I.gear]
          ] as const
        ).map(([k, label, icon]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => pressTab(k)} aria-label={label} title={label}>
            {icon(23, tab === k ? 'bold' : 'regular')}
          </button>
        ))}
      </nav>
    </div>
  )
}

function Receive({ s, back, initial }: { s: WalletState; back: () => void; initial?: AddressKey }) {
  const [which, setWhich] = useState<AddressKey | null>(initial ?? null)
  const [done, setDone] = useState('')
  const kinds = ADDRESS_KINDS.filter((k) => s[k.key])
  const copyIt = (k: string, a: string) => copy(a).then(() => (setDone(k), setTimeout(() => setDone(''), 1500)))
  const one = kinds.find((k) => k.key === which)
  if (one) {
    const addr = s[one.key]!
    return (
      <Page title={one.name} back={() => (initial ? back() : setWhich(null))} footer={<button className="btn primary" onClick={() => copyIt(one.key, addr)}>{done === one.key ? I.check(18, 'bold') : I.copy(18)} {done === one.key ? 'Copied' : 'Copy address'}</button>}>
        <div className="qrwrap">
          <Qr text={addr} />
          <img className="qrlogo" src={`logos/${one.logo}.png`} alt="" />
        </div>
        <div className="center">
          <Groups a={addr} />
        </div>
        <div className="dim center">{one.hint}{s.settings.mainnet ? '' : '. Testnets are on now'}</div>
      </Page>
    )
  }
  return (
    <Page title="Receive" back={back}>
      <div className="muted">Choose the network the money will come from.</div>
      <div className="group">
        {kinds.map((k) => (
          <div key={k.key} className="opt link" onClick={() => setWhich(k.key)}>
            <img src={`logos/${k.logo}.png`} alt="" style={{ width: 34, height: 34, borderRadius: '50%' }} />
            <div className="grow">
              <div className="t">{k.name}</div>
              <div className="dim">{short(s[k.key])}</div>
            </div>
            <button className="ib" aria-label="Copy" onClick={(e) => (e.stopPropagation(), copyIt(k.key, s[k.key]!))}>
              {done === k.key ? <span className="ok">{I.check(18, 'bold')}</span> : I.copy(18)}
            </button>
          </div>
        ))}
      </div>
    </Page>
  )
}

/** What 24 hours of price movement did to these holdings: dollars (at today's amounts) and percent. */
const dayDelta = (usd: number, pct: number) => usd - usd / (1 + pct / 100)
const signed = (n: number, s: string) => (Math.abs(n) < 0.005 || s === '0.0%' || s === '$0.00' ? '' : n > 0 ? '+' : '−') + s
function Change({ usd, pct }: { usd: number; pct?: number }) {
  if (pct === undefined || !Number.isFinite(pct)) return null
  const d = dayDelta(usd, pct)
  const tone = Math.abs(pct) < 0.05 ? 'flat' : pct > 0 ? 'pos' : 'neg'
  return (
    <span className={`chg ${tone}`}>
      {signed(d, `$${money(Math.abs(d))}`)} <i>{signed(pct, `${Math.abs(pct).toFixed(1)}%`)}</i>
    </span>
  )
}
function DayTotal({ assets }: { assets: Asset[] }) {
  const priced = assets.filter((a) => a.usd !== undefined && a.change24h !== undefined && Number.isFinite(a.change24h))
  if (!priced.length) return null
  const now = priced.reduce((n, a) => n + a.usd!, 0)
  const d = priced.reduce((n, a) => n + dayDelta(a.usd!, a.change24h!), 0)
  const pct = now - d > 0 ? (d / (now - d)) * 100 : 0
  return (
    <div className={`sub chg ${Math.abs(pct) < 0.05 ? 'flat' : pct > 0 ? 'pos' : 'neg'}`}>
      {signed(d, `$${money(Math.abs(d))}`)} <i>{signed(pct, `${Math.abs(pct).toFixed(1)}%`)}</i> <span className="dim">past 24h</span>
    </div>
  )
}

/* ---------------- the total and its chart ---------------- */
const chartKv: KV = {
  get: (k) => chrome.storage.local.get(k).then((r) => r[k] as string | undefined),
  set: (k, v) => chrome.storage.local.set({ [k]: v })
}
const RANGE_PREF = 'homeRange'
const savedRange = (): ChartRange => {
  try {
    const r = localStorage.getItem(RANGE_PREF)
    return r === '7d' || r === '30d' ? r : '1d'
  } catch {
    return '1d'
  }
}
const pointTime = (t: number) => new Date(t * 1000).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/**
 * The wallet's value over the range. The line from the stored price histories is drawn at once, from the last known
 * balances; the histories are then brought up to date (only the points after the last stored one) while the popup is
 * on screen, without waiting for the balances. The day's real total is remembered once the network answers.
 * undefined while loading, null when there is nothing to draw.
 */
function usePortfolioLine(s: WalletState, assets: Asset[] | null, total: number, ready: boolean, range: ChartRange): Line | null | undefined {
  const [l, setL] = useState<Line | null | undefined>(undefined)
  const shown = useShown()
  const mainnet = s.settings.mainnet
  const wallet = walletId([s.sol, s.evm, s.btc, s.tron, s.ton, s.zec])
  const custom = s.settings.customChains
  useEffect(() => setL(undefined), [wallet, range])
  useEffect(() => {
    if (!mainnet) return setL(null)
    if (!assets) return
    let live = true
    let got = false
    const o = { kv: chartKv, wallet, range, assets, llamaOf: (id?: number) => [...EVM_CHAINS, ...custom].find((c) => c.id === id)?.llama }
    void cachedChart(o).then((x) => live && !got && x && setL(x), () => undefined)
    if (shown)
      freshChart(o).then(
        (x) => live && ((got = true), setL((prev) => x ?? prev ?? null)),
        () => live && setL((prev) => prev ?? null)
      )
    return () => void (live = false)
  }, [mainnet, wallet, range, assets, shown])
  useEffect(() => {
    if (mainnet && ready && assets) void recordTotal(chartKv, wallet, total)
  }, [mainnet, ready, assets, wallet])
  return l
}

/** The total with its change, and under it the value of the wallet over 1D / 7D / 30D. Hover shows a moment. */
function PortfolioHead({ s, assets, chartAssets, mine, total, ready, addresses }: { s: WalletState; assets: Asset[] | null; chartAssets: Asset[] | null; mine: boolean; total: number; ready: boolean; addresses: () => void }) {
  const [range, setRange] = useState<ChartRange>(savedRange)
  const [hover, setHover] = useState<number | null>(null)
  const mainnet = s.settings.mainnet
  const l = usePortfolioLine(s, mine ? chartAssets : null, total, ready, range)
  const pts = useMemo(() => l?.points.map((p) => ({ t: p.t, p: p.v })) ?? null, [l])
  const at = hover !== null ? pts?.[hover] : undefined
  const [whole, cents] = money(at ? at.p : total).split('.')
  const pick = (r: ChartRange) => {
    setRange(r)
    setHover(null)
    try {
      localStorage.setItem(RANGE_PREF, r)
    } catch {
      /* the range is just not remembered */
    }
  }
  // the change over the range (or up to the moment under the cursor); 1D without hover keeps the 24-hour change
  const first = pts?.[0]?.p
  const d = first !== undefined ? (at ? at.p : total) - first : 0
  const pct = first ? (d / first) * 100 : 0
  return (
    <>
      {/* the change line has a row of its own under the total and the addresses: moving along the chart changes
          its text, and in the narrow column it would wrap and make the whole head jump */}
      <div className="hero">
        <div className="grow">
          <div className={`sum${whole.length > 6 ? ' long' : ''}`}>
            ${whole}
            <small>.{cents}</small>
          </div>
        </div>
        <button className="nets" onClick={addresses} title="Deposit addresses on all networks">
          <Networks />
          <span>
            Addresses {I.next(13, 'bold')}
          </span>
        </button>
        <div className="subrow">
          {!mainnet ? (
            <div className="sub">Testnets: coins have no value</div>
          ) : first !== undefined && (at || range !== '1d') ? (
            <div className={`sub chg ${Math.abs(pct) < 0.05 ? 'flat' : pct > 0 ? 'pos' : 'neg'}`}>
              {signed(d, `$${money(Math.abs(d))}`)} <i>{signed(pct, `${Math.abs(pct).toFixed(1)}%`)}</i> <span className="dim">{at ? pointTime(at.t) : RANGE_WORD[range]}</span>
            </div>
          ) : (
            <DayTotal assets={assets || []} />
          )}
        </div>
      </div>
      {mainnet && l !== null && (
        <div className="pchart">
          <Chart points={pts} hover={hover} onHover={setHover} height={72} minRel={0.01} label="Wallet value" />
          <div className="pfoot">
            <span className="dim" title={CHART_HINT}>
              {l ? chartNote(l, range) : ''}
            </span>
            <div className="seg ranges">
              {(['1d', '7d', '30d'] as ChartRange[]).map((r) => (
                <button key={r} className={range === r ? 'on' : ''} onClick={() => pick(r)}>
                  {RANGE_LABEL[r]}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  )
}

/* ---------------- token screen ---------------- */
const keyForChain = (c: string): AddressKey => (c === 'solana' ? 'sol' : c === 'evm' ? 'evm' : c === 'bitcoin' ? 'btc' : c === 'zcash' ? 'zec' : (c as AddressKey))
const RANGE_LABEL: Record<ChartRange, string> = { '1d': '1D', '7d': '7D', '30d': '30D' }
const RANGE_WORD: Record<ChartRange, string> = { '1d': 'past 24h', '7d': 'past week', '30d': 'past month' }
const fmtPrice = (p: number) => (p >= 1000 ? p.toLocaleString('en-US', { maximumFractionDigits: 0 }) : p >= 1 ? p.toFixed(2) : p >= 0.01 ? p.toFixed(4) : p.toPrecision(3))

/** Explorer page for the token (its contract) or for the wallet's coin balance on that network. */
function explorerFor(s: WalletState, a: Asset): string | undefined {
  const main = s.settings.mainnet
  const contract = a.id !== 'native' && a.id !== 'SOL' && a.id !== a.symbol
  if (a.chain === 'solana') return contract ? `https://solscan.io/token/${a.id}${main ? '' : '?cluster=devnet'}` : `https://solscan.io/account/${s.sol}${main ? '' : '?cluster=devnet'}`
  if (a.chain === 'evm') {
    const c = [...EVM_CHAINS, ...s.settings.customChains].find((x) => x.id === a.chainId)
    if (!c?.explorer) return undefined
    return contract ? `${c.explorer}/token/${a.id}?a=${s.evm}` : `${c.explorer}/address/${s.evm}`
  }
  if (a.chain === 'bitcoin') return `https://mempool.space/${main ? '' : 'testnet4/'}address/${s.btc}`
  if (a.chain === 'tron') return `https://${main ? '' : 'nile.'}tronscan.org/#/address/${s.tron}`
  if (a.chain === 'ton') return `https://${main ? '' : 'testnet.'}tonviewer.com/${s.ton}`
  if (a.chain === 'zcash') return main ? `https://blockchair.com/zcash/address/${s.zec}` : `https://testnet.zcashexplorer.app/address/${s.zec}`
}

function TokenScreen({ s, a, back, send, receive, swap, stake }: { s: WalletState; a: Asset; back: () => void; send?: () => void; receive: () => void; swap?: () => void; stake?: () => void }) {
  const [range, setRange] = useState<ChartRange>('1d')
  const [points, setPoints] = useState<{ t: number; p: number }[] | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [copied, setCopied] = useState(false)
  const llama = a.chain === 'evm' ? [...EVM_CHAINS, ...s.settings.customChains].find((c) => c.id === a.chainId)?.llama : undefined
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
    <div className="app">
      <div className="bar">
        <button className="ib" onClick={back} aria-label="Back">
          {I.back()}
        </button>
        <TokenIcon symbol={a.symbol} icon={a.icon} chain={a.chain} chainId={a.chainId} size={28} />
        <div className="title">
          {a.symbol} {a.chainName !== a.symbol && <span className="chainname">{a.chainName}</span>}
        </div>
      </div>
      <div className="scroll">
        <div className="tokhead">
          <div className="price">{at !== undefined ? `$${fmtPrice(at)}` : '—'}</div>
          {pct !== undefined && Number.isFinite(pct) && (
            <div className={`chg ${Math.abs(pct) < 0.05 ? 'flat' : pct > 0 ? 'pos' : 'neg'}`}>
              {signed(pct, `${Math.abs(pct).toFixed(2)}%`)}{' '}
              <span className="dim">{shown ? new Date(shown.t * 1000).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : RANGE_WORD[range]}</span>
            </div>
          )}
        </div>
        <Chart points={points} hover={hover} onHover={setHover} />
        <div className="seg ranges">
          {(['1d', '7d', '30d'] as ChartRange[]).map((r) => (
            <button key={r} className={range === r ? 'on' : ''} onClick={() => setRange(r)}>
              {RANGE_LABEL[r]}
            </button>
          ))}
        </div>
        <div className="actions">
          {send && (
          <button className="act" onClick={send}>
            <span>{I.send(20, 'bold')}</span>Send
          </button>
          )}
          <button className="act" onClick={receive}>
            <span>{I.receive(20, 'bold')}</span>Receive
          </button>
          {swap && (
            <button className="act" onClick={swap}>
              <span>{I.swap(20, 'bold')}</span>Swap
            </button>
          )}
          {stake && (
            <button className="act" onClick={stake}>
              <span>{I.layers(20, 'bold')}</span>Staking
            </button>
          )}
          {link && (
            <a className="act" href={link} target="_blank" rel="noreferrer">
              <span>{I.external(19, 'bold')}</span>Explorer
            </a>
          )}
        </div>
        <div className="kv">
          <span>Balance</span>
          <span>
            {trim(a.ui)} {a.symbol}
          </span>
          {a.usd !== undefined && (
            <>
              <span>Value</span>
              <span>${money(a.usd)}</span>
              {a.change24h !== undefined && (
                <>
                  <span>Past 24h</span>
                  <span>
                    <Change usd={a.usd} pct={a.change24h} />
                  </span>
                </>
              )}
            </>
          )}
          <span>Network</span>
          <span className="chainval">
            {logoUrl(chainKey(a.chain, a.chainId)) && <img src={logoUrl(chainKey(a.chain, a.chainId))} alt="" />}
            {a.chainName}
          </span>
          {contract && (
            <>
              <span>Contract</span>
              <span>
                <button className="linkbtn" onClick={() => copy(contract).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}>
                  {short(contract)} {copied ? <span className="ok">{I.check(14, 'bold')}</span> : I.copy(14)}
                </button>
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** Index of the point nearest to the fraction `f` (0…1) of the time span. */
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
 * Price line with a soft fill; hovering shows the price at that moment. `minRel` keeps a tiny move from filling
 * the height (the wallet total: ±$5 on $10,000 stays a nearly flat line).
 */
function Chart({ points, hover, onHover, height = 150, minRel = 0, label = 'Price chart' }: { points: { t: number; p: number }[] | null; hover: number | null; onHover: (i: number | null) => void; height?: number; minRel?: number; label?: string }) {
  // a dot-matrix chart: the width is measured so the dots stay square at any popup or side panel size
  const box = useRef<HTMLDivElement>(null)
  const [W, setW] = useState(360)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(Math.max(120, Math.round(el.getBoundingClientRect().width))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const H = height
  if (!points) return <div ref={box} className="chart loading" style={{ height: H }} />
  if (points.length < 2) return <div ref={box} className="chart empty" style={{ height: H }}>No price history for this token</div>
  const ps = points.map((x) => x.p)
  const lo = Math.min(...ps)
  const hi = Math.max(...ps)
  const pad = (hi - lo) * 0.08 + Math.max(0, hi * minRel - (hi - lo)) / 2 || hi * 0.01 || 1
  const STEP = 6
  const cols = Math.max(8, Math.floor(W / STEP))
  const rows = Math.max(6, Math.floor(H / STEP))
  const ox = (W - cols * STEP) / 2
  const level = (p: number) => Math.max(1, Math.min(rows, Math.round(((p - (lo - pad)) / (hi - lo + 2 * pad)) * rows)))
  const at = Array.from({ length: cols }, (_, c) => nearestAt(points, cols === 1 ? 0 : c / (cols - 1)))
  const up = points[points.length - 1].p >= points[0].p
  const color = up ? 'var(--pos)' : 'var(--neg)'
  const hc = hover === null ? -1 : at.findIndex((i, c) => i === hover && (c === cols - 1 || at[c + 1] !== hover))
  const d = 3.4
  let faint = ''
  let top = ''
  at.forEach((i, c) => {
    const n = level(points[i].p)
    const x = (ox + c * STEP + (STEP - d) / 2).toFixed(1)
    for (let r = 0; r < n; r++) {
      const y = (H - (r + 1) * STEP + (STEP - d) / 2).toFixed(1)
      if (r === n - 1) top += `M${x} ${y}h${d}v${d}h-${d}z`
      else if (c !== hc) faint += `M${x} ${y}h${d}v${d}h-${d}z`
    }
  })
  let col = ''
  if (hc >= 0) {
    const n = level(points[at[hc]].p)
    const x = (ox + hc * STEP + (STEP - d) / 2).toFixed(1)
    for (let r = 0; r < n - 1; r++) col += `M${x} ${(H - (r + 1) * STEP + (STEP - d) / 2).toFixed(1)}h${d}v${d}h-${d}z`
  }
  const move = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    onHover(nearestAt(points, (e.clientX - r.left) / r.width))
  }
  return (
    <div ref={box} className="chart" style={{ height: H }} onMouseMove={move} onMouseLeave={() => onHover(null)} role="img" aria-label={label}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block' }}>
        <path d={faint} fill="var(--text)" opacity="0.09" />
        {col && <path d={col} fill="var(--text)" opacity="0.55" />}
        <path d={top} fill={color} />
      </svg>
    </div>
  )
}

/** Overlapping logos of every network the wallet covers. */
function Networks() {
  return (
    <span className="netrow">
      {NETWORK_LOGOS.slice(0, 3).map((n) => (
        <img key={n} src={`logos/${n}.png`} alt={n} />
      ))}
      <i>+{NETWORK_LOGOS.length - 3}</i>
    </span>
  )
}

/* ---------------- wallets on one phrase ---------------- */
/** Winter: slow snow behind Home (pure CSS; hidden when the system asks for less motion). */
const FLAKES = flakes(30)
const Snowfall = () => (
  <div className="snow" aria-hidden="true">
    {FLAKES.map((f, i) => (
      <i
        key={i}
        style={
          {
            '--x': `${(f.x * 100).toFixed(2)}%`,
            '--s': `${f.size}px`,
            '--o': f.opacity,
            '--d': `${(60 / f.speed).toFixed(2)}s`,
            '--p': `${(-f.phase * 60 / f.speed).toFixed(2)}s`,
            '--w': `${(30 / f.sway).toFixed(2)}s`,
            '--dx': `${f.drift}px`
          } as React.CSSProperties
        }
      />
    ))}
  </div>
)

const Avatar = ({ n, size = 26, kind }: { n: number; size?: number; kind?: WalletState['kind'] }) => (
  <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.42 }}>
    {kind === 'imported' || kind === 'watch' ? avatarIcon(kind, size) : n + 1}
  </span>
)

function Accounts({ s, back, reload }: { s: WalletState; back: () => void; reload: () => void }) {
  const [menu, setMenu] = useState<number | null>(null)
  const [renaming, setRenaming] = useState<number | null>(null)
  const [name, setName] = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const [err, setErr] = useState('')
  const run = (type: string, args: Record<string, unknown>) => bg(type, args).then(reload, (e) => setErr(errText(e)))
  const visible = s.accounts.filter((a) => !a.hidden)
  const hidden = s.accounts.filter((a) => a.hidden)
  const row = (a: WalletState['accounts'][number]) => (
    <div key={a.index}>
      <div className={`item acc${a.index === s.account ? ' on' : ''}`} onClick={() => (a.hidden ? undefined : run('account:select', { index: a.index }).then(back))}>
        <Avatar n={a.index} size={36} kind={a.kind} />
        <div className="grow">
          {renaming === a.index ? (
            <input
              className="input"
              style={{ minHeight: 36, padding: '6px 10px' }}
              value={name}
              autoFocus
              maxLength={32}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && name.trim()) void run('account:rename', { index: a.index, name }).then(() => setRenaming(null))
                if (e.key === 'Escape') setRenaming(null)
              }}
            />
          ) : (
            <>
              <div className="name">
                {a.name}
                <KindBadge a={a} />
              </div>
              <div className="meta">{walletMeta(a)}</div>
            </>
          )}
        </div>
        {renaming !== a.index && a.total !== undefined && <span className="dim">${money(a.total)}</span>}
        {a.index === s.account && renaming !== a.index && <span className="ok">{I.check(16, 'bold')}</span>}
        <button className="ib" aria-label="Actions" onClick={(e) => (e.stopPropagation(), setMenu(menu === a.index ? null : a.index))}>
          {I.dots(18, 'bold')}
        </button>
      </div>
      {menu === a.index && (
        <div className="accmenu">
          <button onClick={() => (setRenaming(a.index), setName(a.name), setMenu(null))}>
            {I.pencil(15)} Rename
          </button>
          <button onClick={() => (setMenu(null), run('account:hide', { index: a.index, hidden: !a.hidden }))}>
            {a.hidden ? I.eye(15) : I.eyeOff(15)} {a.hidden ? 'Show' : 'Hide'}
          </button>
          <ShowKeyButton a={a} />
        </div>
      )}
    </div>
  )
  return (
    <Page
      title="Wallets"
      back={back}
      footer={<AddWallet s={s} reload={reload} back={back} />}
    >
      <div className="muted">The phrase restores its wallets anywhere. An imported key is stored separately, and a watch-only address cannot sign.</div>
      <div className="list">{visible.map(row)}</div>
      {hidden.length > 0 && (
        <>
          <button className="fold" onClick={() => setShowHidden(!showHidden)}>
            <span className="ticon">{showHidden ? I.down(15, 'bold') : I.next(15, 'bold')}</span>
            Hidden: {hidden.length}
          </button>
          {showHidden && <div className="list">{hidden.map(row)}</div>}
        </>
      )}
      {err && <Note level="block">{err}</Note>}
    </Page>
  )
}

/* ---------------- send ---------------- */
function Send({ s, assets, initial, lock, back }: { s: WalletState; assets: Asset[]; initial?: Asset; lock?: boolean; back: () => void }) {
  const usable = assets.filter((a) => BigInt(a.amount) > 0n)
  const list = usable.length ? usable : assets
  const [key, setKey] = useState(initial ? initial.chain + (initial.chainId || '') + initial.id : '')
  const asset = list.find((a) => a.chain + (a.chainId || '') + a.id === key) || list[0]
  const [to, setTo] = useState('')
  const [amount, setAmountRaw] = useState('')
  const [max, setMax] = useState(false)
  const setAmount = (v: string, isMax = false) => (setAmountRaw(v), setMax(isMax))
  const [verdict, setVerdict] = useState<{ level: string; message: string } | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState(false)
  // a .eth / .sol / .ton name: its address is checked like a typed one
  const named = useRecipientName(asset?.chain, to)
  const target = named.address || to
  useEffect(() => {
    setVerdict(null)
    if (!asset || target.trim().length < 32) return
    const h = setTimeout(() => bg('checkRecipient', { chain: asset.chain, to: target, token: asset.id === 'SOL' || asset.id === 'native' ? undefined : asset.id }).then(setVerdict, () => undefined), 300)
    return () => clearTimeout(h)
  }, [target, key])
  if (preview) return <Confirm p={preview} back={() => setPreview(null)} done={back} />
  if (!asset)
    return (
      <Page title="Send" back={back}>
        <div className="empty">Nothing to send yet: the wallet has no coins.</div>
      </Page>
    )
  if (pick)
    return (
      <Page title="What to send" back={() => setPick(false)}>
        <div className="list">
          {list.map((a) => (
            <div className="item" key={a.chain + (a.chainId || '') + a.id} onClick={() => (setKey(a.chain + (a.chainId || '') + a.id), setPick(false))}>
              <TokenIcon symbol={a.symbol} icon={a.icon} chain={a.chain} chainId={a.chainId} />
              <div className="grow">
                <div className="name">{a.symbol}</div>
                <div className="meta">{a.chainName}</div>
              </div>
              <div className="val">
                <b>{trim(a.ui)}</b>
              </div>
            </div>
          ))}
        </div>
      </Page>
    )
  const book = s.book.filter((b) => b.chain === asset.chain)
  const price = asset.usd !== undefined && Number(asset.ui) > 0 ? asset.usd / Number(asset.ui) : undefined
  const check = async () => {
    setBusy(true)
    setErr('')
    try {
      if (asset.chain === 'evm' && asset.chainId !== s.settings.evmChainId) await bg('settings', { patch: { evmChainId: asset.chainId } })
      setPreview(await bg<Preview>('prepareSend', { chain: asset.chain, asset: asset.id, amount, to, decimals: asset.decimals, symbol: asset.symbol, max }))
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Page title="Send" back={back} footer={<button className="btn primary" disabled={busy || !to || !amount || verdict?.level === 'block' || named.busy || !!named.error} onClick={check}>{busy ? 'Checking…' : !amount ? 'Enter an amount' : !to ? 'Enter an address' : verdict?.level === 'block' ? 'Address blocked' : 'Continue'}</button>}>
      <AmountBox
        label="Amount"
        value={amount}
        onChange={(v) => setAmount(v)}
        token={asset}
        onToken={lock ? undefined : () => setPick(true)}
        left={price && Number(amount) ? `≈ $${money(Number(amount) * price)}` : asset.chainName}
        right={
          <>
            {trim(asset.ui)} {asset.symbol}
            <button className="linkbtn" onClick={() => setAmount(maxOf(asset), true)}>
              Max
            </button>
          </>
        }
      />
      <input className="input" placeholder={(PLACEHOLDER[asset.chain] || 'Recipient address') + (asset.chain === 'evm' ? ' or .eth name' : asset.chain === 'solana' ? ' or .sol name' : asset.chain === 'ton' ? ' or .ton name' : '')} value={to} onChange={(e) => setTo(e.target.value)} spellCheck={false} autoComplete="off" />
      <NameLine r={named} />
      {verdict && <Note level={verdict.level === 'block' ? 'block' : verdict.level === 'warn' ? 'warn' : 'ok'}>{verdict.message}</Note>}
      {book.length > 0 && !to && (
        <div className="list">
          <div className="section" style={{ margin: '0 0 2px' }}>Contacts</div>
          {book.slice(0, 4).map((b) => (
            <div className="item" key={b.id} onClick={() => setTo(b.address)}>
              <span className="ticon" style={{ width: 34, height: 34 }}>
                {I.book(16)}
              </span>
              <div className="grow">
                <div className="name">{b.label}</div>
                <div className="meta">{short(b.address)}</div>
              </div>
            </div>
          ))}
        </div>
      )}
      {err && <Note level="block">{err}</Note>}
    </Page>
  )
}

/** A dark well with a big amount typed right inside it, the coin on a pill to the right, details under it. */
function AmountBox({ label, value, onChange, readOnly, token, onToken, left, right }: { label: string; value: string; onChange?: (v: string) => void; readOnly?: boolean; token?: { symbol: string; icon?: string; chain?: string; chainId?: number }; onToken?: () => void; left?: ReactNode; right?: ReactNode }) {
  return (
    <div className="abox">
      <div className="abox-lbl">{label}</div>
      <div className="abox-row">
        {readOnly ? (
          <div className={`abox-out${value ? '' : ' empty'}`}>{value || '0'}</div>
        ) : (
          <input inputMode="decimal" placeholder="0" value={value} onChange={(e) => onChange?.(e.target.value.replace(',', '.'))} aria-label={label} autoFocus />
        )}
        <button className="tokbtn" onClick={onToken} disabled={!onToken}>
          {token ? <TokenIcon symbol={token.symbol} icon={token.icon} chain={token.chain} chainId={token.chainId} size={28} /> : null}
          {token?.symbol || 'Choose'}
          {onToken && I.down(14, 'bold')}
        </button>
      </div>
      {(left || right) && (
        <div className="abox-foot">
          <span>{left}</span>
          <span className="abox-bal">{right}</span>
        </div>
      )}
    </div>
  )
}
/** Everything minus a little of the network coin left for fees (Bitcoin: the fee comes out of the amount). */
function maxOf(a: Asset) {
  const keep = a.id === 'SOL' ? 1_000_000n : a.id === 'native' ? 10n ** 15n : a.id === 'TRX' ? 2_000_000n : a.id === 'TON' ? 50_000_000n : 0n
  const v = BigInt(a.amount) > keep ? BigInt(a.amount) - keep : 0n
  const sv = v.toString().padStart(a.decimals + 1, '0')
  const frac = sv.slice(sv.length - a.decimals).replace(/0+$/, '')
  return sv.slice(0, sv.length - a.decimals) + (frac ? '.' + frac : '')
}

/* ---------------- confirmation (own operations and websites) ---------------- */
/**
 * A neutral mark for a site: the first letter of its host, or a globe. Nothing is loaded from the site: its icon would
 * be a picture the site chooses, and fetching it would tell the site the wallet is open. The host next to it is what
 * to check.
 */
function Favicon({ origin }: { origin: string }) {
  let host = ''
  try {
    host = new URL(origin).hostname.replace(/^www\./, '')
  } catch {
    /* not a URL: the globe */
  }
  const letter = /^[a-z0-9]/i.test(host) && !host.startsWith('xn--') ? host[0].toUpperCase() : ''
  return <span className="fav" aria-hidden="true">{letter || I.globe(17)}</span>
}

/**
 * The whole message or typed data in a scroll box, with its length. When it does not fit, the person has to scroll
 * to its end before the confirm button works: the end of a long payload is where a blind-signing trick would hide.
 */
function MessageBox({ text, onRead }: { text: string; onRead: () => void }) {
  const box = useRef<HTMLPreElement>(null)
  const done = useRef(false)
  const [state, setState] = useState<'new' | 'long' | 'read'>('new')
  const check = () => {
    const el = box.current
    if (!el || done.current) return
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 4) {
      done.current = true
      setState('read')
      onRead()
    } else setState('long')
  }
  useEffect(() => {
    // fonts and the window size can change the height after the first paint: check again whenever it does
    check()
    const ro = typeof ResizeObserver === 'function' && box.current ? new ResizeObserver(check) : null
    if (ro && box.current) ro.observe(box.current)
    return () => ro?.disconnect()
  }, [text])
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <div className="dim" style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <span>Full text to sign</span>
        <span>{text.length.toLocaleString('en-US')} characters</span>
      </div>
      <pre ref={box} onScroll={check} className="input" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0, maxHeight: 220, overflow: 'auto', fontSize: 12.5 }}>
        {text}
      </pre>
      {state === 'long' && <div className="dim">Scroll to the end of the text to confirm</div>}
    </div>
  )
}

function PreviewBody({ p, onRead = () => undefined }: { p: Preview; onRead?: () => void }) {
  return (
    <>
      {p.origin && (
        <div className="site">
          <Favicon origin={p.origin} />
          <div>
            <b>{new URL(p.origin).host}</b>
            <span className="dim">{p.origin.startsWith('https:') ? 'Secure connection' : 'Not encrypted (http)'}</span>
          </div>
        </div>
      )}
      {p.changes.length > 0 && (
        <div className="flow">
          {p.changes.map((c, i) => (
            <div className="line" key={i}>
              <TokenIcon symbol={c.symbol} icon={c.icon} size={30} badge={false} />
              <div className="grow muted">{c.amount.startsWith('-') ? 'You send' : 'You get'}</div>
              <div style={{ textAlign: 'right' }}>
                <div className={`amt ${c.amount.startsWith('-') ? '' : 'pos'}`}>
                  {c.amount} {c.symbol}
                </div>
                {c.usd !== undefined && <div className="dim">${money(Math.abs(c.usd))}</div>}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="kv">
        {p.wallet && (
          <>
            <span>Wallet</span>
            <span>
              {p.wallet.name} · {short(p.wallet.address)}
            </span>
          </>
        )}
        <span>Network</span>
        <span className="chainval">
          {logoUrl(chainKey(p.chain, p.chainId)) && <img src={logoUrl(chainKey(p.chain, p.chainId))} alt="" />}
          {p.network}
        </span>
        {p.to && (
          <>
            <span>Recipient</span>
            <span>
              {p.to.label ? <b style={{ display: 'block' }}>{p.to.label}</b> : null}
              {p.to.name ? <b style={{ display: 'block' }}>{p.to.name}</b> : null}
              <Groups a={p.to.address} />
            </span>
          </>
        )}
        {p.fee && (
          <>
            <span>Fee</span>
            <span>{p.fee}</span>
          </>
        )}
        {p.details?.map((d, i) => (
          <Fragment key={'d' + i}>
            <span>{d.label}</span>
            <span style={{ wordBreak: 'break-all' }}>{d.value}</span>
          </Fragment>
        ))}
        {p.rpc && (
          <>
            <span>Node (RPC)</span>
            <span style={{ wordBreak: 'break-all' }}>{p.rpc}</span>
          </>
        )}
      </div>
      {p.message !== undefined && <MessageBox text={p.message} onRead={onRead} />}
      {p.flags.map((f, i) => (
        <Note key={i} level={f.level === 'block' ? 'block' : f.level === 'warn' ? 'warn' : 'info'}>
          {f.message}
        </Note>
      ))}
    </>
  )
}

function Confirm({ p, back, done, onDecided }: { p: Preview; back: () => void; done: () => void; onDecided?: () => void }) {
  const [password, setPassword] = useState('')
  const [ack, setAck] = useState(false)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [result, setResult] = useState<any>(null)
  useEffect(() => {
    const t = setTimeout(() => setReady(true), 1200)
    return () => clearTimeout(t)
  }, [])
  // a message that does not fit must be scrolled to its end first
  const [read, setRead] = useState(p.message === undefined)
  const blocked = p.level === 'block'
  // a red flag the person may override (an unlimited approval): its red text stays on screen, and the password,
  // whatever the limits, is the confirmation
  const danger = p.level === 'danger'
  const needPassword = p.needPassword || danger
  const can = ready && read && !blocked && (p.level !== 'warn' || ack) && (!needPassword || password)
  const go = async () => {
    setBusy(true)
    setErr('')
    try {
      setResult(await bg('confirm', { id: p.id, password: needPassword ? password : undefined }))
      onDecided?.()
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  if (result && !p.origin)
    return (
      <Page title="" footer={<button className="btn primary" onClick={done}>Done</button>}>
        <div style={{ display: 'grid', justifyItems: 'center', gap: 12, paddingTop: 60, textAlign: 'center' }}>
          <span className="ticon" style={{ width: 64, height: 64, background: 'rgba(19,138,74,0.1)', color: 'var(--pos)' }}>
            {I.check(30)}
          </span>
          <div className="big">Sent</div>
          <div className="muted">The network will confirm it in a few seconds. You can see the status in History.</div>
          {result.explorer && (
            <a href={result.explorer} target="_blank" rel="noreferrer" className="btn small">
              {I.external(15)} Open in explorer
            </a>
          )}
        </div>
      </Page>
    )
  const reject = () => (p.origin ? bg('reject', { id: p.id }).finally(leaveApproval) : back())
  return (
    <Page
      title={blocked && p.kind !== 'connect' ? 'Action blocked' : p.title}
      back={p.origin ? undefined : back}
      footer={
        <>
          {p.level === 'warn' && !blocked && (
            <button className="ackrow" onClick={() => setAck(!ack)} aria-pressed={ack}>
              <span className={`switch${ack ? ' on' : ''}`} />
              I have read the warnings
            </button>
          )}
          {needPassword && !blocked && <input className="input" type="password" placeholder={p.passwordReason || 'Password needed'} value={password} onChange={(e) => setPassword(e.target.value)} />}
          {err && <Note level="block">{err}</Note>}
          <div className="row2">
            <button className="btn" onClick={reject}>{blocked ? 'Close' : 'Reject'}</button>
            {!blocked && <button className="btn primary" disabled={!can || busy} onClick={go}>{busy ? 'Signing…' : danger ? 'Confirm anyway' : p.kind === 'connect' ? 'Connect' : p.kind === 'network' ? 'Switch' : 'Confirm'}</button>}
          </div>
        </>
      }
    >
      <PreviewBody p={p} onRead={() => setRead(true)} />
    </Page>
  )
}

function Approve({ id, s, onUnlocked }: { id: string; s: WalletState; onUnlocked: () => void }) {
  const [p, setP] = useState<Preview | null | undefined>(undefined)
  useEffect(() => {
    document.body.classList.add('wide')
    void bg<Preview | null>('pending', { id }).then(setP)
    const port = chrome.runtime.connect({ name: 'approval' }) // keeps the background alive while this window is open
    return () => port.disconnect()
  }, [id])
  if (p === undefined) return <div className="app" />
  if (p === null)
    return (
      <Page title="Request expired">
        <div className="muted">Close this window and try again on the site.</div>
      </Page>
    )
  if (!s.unlocked && p.level !== 'block')
    return (
      <Page title="Unlock wallet">
        {p.origin && (
          <div className="site">
            <Favicon origin={p.origin} />
            <div>
              <b>{new URL(p.origin).host}</b>
              <span className="dim">asks for access to your wallet</span>
            </div>
          </div>
        )}
        <Unlock compact onDone={() => onUnlocked()} />
      </Page>
    )
  return <Confirm p={p} back={() => bg('reject', { id }).finally(leaveApproval)} done={leaveApproval} onDecided={leaveApproval} />
}

/* ---------------- swap ---------------- */
type SwapToken = { id: string; symbol: string; decimals: number; icon?: string; name?: string; isVerified?: boolean; usdPrice?: number }
const USDC: SwapToken = { id: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', decimals: 6 }
const WSOL_MINT = 'So11111111111111111111111111111111111111112'

function Swap({ s, assets, back, initialFrom }: { s: WalletState; assets: Asset[]; back: () => void; initialFrom?: string }) {
  const held = assets.filter((a) => a.chain === 'solana' && BigInt(a.amount) > 0n)
  const [fromId, setFromId] = useState(initialFrom || 'SOL')
  const [to, setTo] = useState<SwapToken>(USDC)
  const [amount, setAmount] = useState('')
  const [out, setOut] = useState<{ out: string; impact: number } | null>(null)
  const [quoting, setQuoting] = useState(false)
  const [pick, setPick] = useState<null | 'from' | 'to'>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const from = held.find((a) => a.id === fromId) || held[0]
  const mainnet = s.settings.mainnet
  useEffect(() => {
    setOut(null)
    setErr('')
    if (!mainnet || !from || !Number(amount)) return
    setQuoting(true)
    const h = setTimeout(
      () =>
        bg<{ out: string; impact: number }>('quote', { inputMint: from.id, outputMint: to.id, amount, decimals: from.decimals, outDecimals: to.decimals })
          .then(setOut, (e) => setErr(errText(e)))
          .finally(() => setQuoting(false)),
      450
    )
    return () => clearTimeout(h)
  }, [amount, fromId, to.id, mainnet])
  if (preview) return <Confirm p={preview} back={() => setPreview(null)} done={back} />
  if (pick === 'from')
    return (
      <Page title="You pay" back={() => setPick(null)}>
        <div className="list">
          {held.map((a) => (
            <div className="item" key={a.id} onClick={() => (setFromId(a.id), setPick(null))}>
              <TokenIcon symbol={a.symbol} icon={a.icon} chain="solana" />
              <div className="grow">
                <div className="name">{a.symbol}</div>
                <div className="meta">{a.name || 'Solana'}</div>
              </div>
              <div className="val">
                <b>{trim(a.ui)}</b>
              </div>
            </div>
          ))}
        </div>
      </Page>
    )
  if (pick === 'to') return <TokenSearch back={() => setPick(null)} onPick={(t) => (setTo(t), setPick(null))} exclude={from?.id === 'SOL' ? WSOL_MINT : from?.id} held={held} />
  const flip = () => {
    const back2 = held.find((a) => a.id === (to.id === WSOL_MINT ? 'SOL' : to.id))
    if (!from || !back2) return
    setTo({ id: from.id === 'SOL' ? WSOL_MINT : from.id, symbol: from.symbol, decimals: from.decimals, icon: from.icon })
    setFromId(back2.id)
    setAmount(out?.out ? fmt(out.out) : '')
  }
  const go = async () => {
    setBusy(true)
    setErr('')
    try {
      setPreview(await bg<Preview>('prepareSwap', { inputMint: from!.id, outputMint: to.id, amount, decimals: from!.decimals }))
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const price = from && from.usd !== undefined && Number(from.ui) > 0 ? from.usd / Number(from.ui) : undefined
  const rate = out && Number(amount) ? Number(out.out) / Number(amount) : undefined
  return (
    <Page
      title="Swap"
      back={back}
      footer={
        <button className="btn primary" disabled={!mainnet || busy || !from || !out} onClick={go}>
          {!mainnet ? 'Mainnet only' : busy ? 'Preparing swap…' : !Number(amount) ? 'Enter an amount' : quoting ? 'Finding the best rate…' : 'Review swap'}
        </button>
      }
    >
      <div className="swapstack">
        <AmountBox
          label="You pay"
          value={amount}
          onChange={setAmount}
          token={from ? { symbol: from.symbol, icon: from.icon } : undefined}
          onToken={held.length > 1 ? () => setPick('from') : undefined}
          left={price && Number(amount) ? `≈ $${money(Number(amount) * price)}` : 'Solana'}
          right={
            from && (
              <>
                {trim(from.ui)} {from.symbol}
                <button className="linkbtn" onClick={() => setAmount(maxOf(from))}>
                  Max
                </button>
              </>
            )
          }
        />
        <button className="flip" onClick={flip} aria-label="Reverse">
          {I.flip(18, 'bold')}
        </button>
        <AmountBox
          label="You get"
          value={out ? fmt(out.out) : quoting ? '…' : ''}
          readOnly
          token={{ symbol: to.symbol === 'SOL' || to.id === WSOL_MINT ? 'SOL' : to.symbol, icon: to.icon }}
          onToken={() => setPick('to')}
          left={rate ? `1 ${from?.symbol} ≈ ${fmt(rate)} ${to.symbol}` : 'Best rate via Jupiter'}
          right={out && out.impact > 0.005 ? <span className={out.impact > 0.02 ? 'neg' : ''}>Price impact {(out.impact * 100).toFixed(1)}%</span> : undefined}
        />
      </div>
      {!mainnet && <Note>Jupiter works only on mainnet. You can turn it on in settings.</Note>}
      {err && <Note level="block">{err}</Note>}
    </Page>
  )
}

/** What to receive: your own tokens first, then the most-used Solana tokens; search by name, symbol or address. */
function TokenSearch({ back, onPick, exclude, held }: { back: () => void; onPick: (t: SwapToken) => void; exclude?: string; held: Asset[] }) {
  const [q, setQ] = useState('')
  const [lists, setLists] = useState<{ majors: SwapToken[]; top: SwapToken[] } | null>(null)
  const [found, setFound] = useState<SwapToken[] | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    setLists(null)
    void bg<{ majors: SwapToken[]; top: SwapToken[] }>('topTokens').then(setLists, () => setLists({ majors: [], top: [] }))
  }, [attempt])
  useEffect(() => {
    setFound(null)
    if (!q.trim()) return
    const h = setTimeout(() => bg<SwapToken[]>('tokens', { query: q.trim() }).then((l) => setFound(l.slice(0, 30)), () => setFound([])), 250)
    return () => clearTimeout(h)
  }, [q])
  const mintOf = (id: string) => (id === 'SOL' ? WSOL_MINT : id)
  const mine: SwapToken[] = held.filter((a) => mintOf(a.id) !== exclude).map((a) => ({ id: mintOf(a.id), symbol: a.symbol, decimals: a.decimals, icon: a.icon, name: `${trim(a.ui)} ${a.symbol}`, isVerified: true }))
  const mineIds = new Set(mine.map((t) => t.id))
  const row = (t: SwapToken, balance?: boolean) => (
    <div key={t.id} className="item" onClick={() => onPick(t)}>
      <TokenIcon symbol={t.symbol} icon={t.icon} size={36} badge={false} />
      <div className="grow">
        <div className="name">{t.symbol}</div>
        <div className="meta">{t.name}</div>
      </div>
      {balance ? null : t.isVerified ? <span className="tag">{I.shield(13)} verified</span> : <span className="tag neg">unverified</span>}
    </div>
  )
  return (
    <Page title="You get" back={back}>
      <input className="input" placeholder="Name, ticker or token address" value={q} onChange={(e) => setQ(e.target.value)} autoFocus spellCheck={false} />
      {q.trim() ? (
        <div className="list">
          {!found && <div className="dim" style={{ padding: 8 }}>Searching…</div>}
          {found?.length === 0 && <div className="dim" style={{ padding: 8 }}>Nothing found</div>}
          {found?.filter((t) => t.id !== exclude).map((t) => row(t))}
        </div>
      ) : (
        <>
          {mine.length > 0 && (
            <>
              <div className="section">Your tokens</div>
              <div className="list">{mine.map((t) => row(t, true))}</div>
            </>
          )}
          {!lists && <div className="dim" style={{ padding: 8 }}>Loading…</div>}
          {lists && !lists.majors.length && !lists.top.length && (
            <div className="empty">
              Jupiter did not respond, so the token list did not load. Search by name or address still works.
              <button className="btn small" onClick={() => setAttempt((n) => n + 1)}>
                {I.refresh(15)} Retry
              </button>
            </div>
          )}
          {lists && (lists.majors.length > 0 || lists.top.length > 0) && (
            <>
              <div className="section">Popular</div>
              <div className="list">{lists.majors.filter((t) => t.id !== exclude && !mineIds.has(t.id)).map((t) => row(t))}</div>
              <div className="section">Trading now</div>
              <div className="list">{lists.top.filter((t) => t.id !== exclude && !mineIds.has(t.id) && !lists.majors.some((m) => m.id === t.id)).map((t) => row(t))}</div>
            </>
          )}
        </>
      )}
    </Page>
  )
}

/* ---------------- history ---------------- */
const STATUS: Record<string, string> = { sent: 'pending', confirmed: 'done', failed: 'failed', expired: 'expired' }
const solExplorerUrl = (s: WalletState, sig: string) => `https://explorer.solana.com/tx/${sig}${s.settings.mainnet ? '' : s.settings.localnet ? '?cluster=custom&customUrl=' + encodeURIComponent('http://127.0.0.1:18899') : '?cluster=devnet'}`
/** The journal (what this wallet signed here) with the Solana transactions read from the chain: what each was, what
 *  moved and which site asked for it. The list kept from last time draws at once; new transactions come in behind it. */
function Activity({ s }: { s: WalletState }) {
  const [chain, setChain] = useState<ChainTx[]>([])
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    let live = true
    setChain([])
    void bg<ChainTx[]>('history').then((c) => live && setChain(c), () => undefined)
    setLoading(true)
    bg<ChainTx[]>('history:refresh')
      .then((c) => live && setChain(c), () => undefined)
      .finally(() => live && setLoading(false))
    return () => void (live = false)
  }, [s.account, s.sol, s.settings.mainnet, s.settings.localnet])
  const rows = mergeActivity(s.journal, chain)
  const solNet = s.settings.mainnet ? 'Solana' : 'Solana Devnet'
  if (!rows.length)
    return (
      <div className="empty" style={{ marginTop: 12 }}>
        <span style={{ color: 'var(--text-2)' }}>{I.clock(26)}</span>
        {loading ? 'Loading history…' : 'Your transfers, swaps and site actions will show up here.'}
      </div>
    )
  return (
    <div className="list" style={{ paddingTop: 8 }}>
      {rows.map(({ key, j, c }) => {
        const text = activityText(j, c)
        const moved = c ? [...c.changes].sort((x, y) => Number(x.amount.startsWith('+')) - Number(y.amount.startsWith('+'))).slice(0, 2).map((x) => ({ symbol: x.symbol, icon: x.icon, chain: 'solana' as ChainKind, chainId: undefined })) : []
        const assets = j?.assets?.length ? j.assets : moved
        const status = j ? j.status : c!.status
        const explorer = j ? j.explorer : solExplorerUrl(s, c!.id)
        return (
          <div className="item" key={key} onClick={() => explorer && window.open(explorer, '_blank')}>
            {assets.length ? (
              <span className={`jicons n${Math.min(2, assets.length)}`}>
                {assets.slice(0, 2).map((x, i) => (
                  <TokenIcon key={i} symbol={x.symbol} icon={x.icon} chain={i === 0 ? x.chain : undefined} chainId={x.chainId} size={assets.length > 1 ? 28 : 36} />
                ))}
              </span>
            ) : (
              <span className="ticon" style={{ width: 36, height: 36, color: 'var(--text-2)' }}>
                {j?.kind === 'swap' ? I.swap(17) : j?.kind === 'dapp' || c?.protocol ? I.globe(17) : I.send(17)}
              </span>
            )}
            <div className="grow">
              <div className="name ell" style={{ fontSize: 14 }}>{text.title}</div>
              {text.flow ? <div className="moved ell">{text.flow}</div> : null}
              <div className="meta">
                {new Date(j ? j.t : c!.t).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                {j ? '' : `, ${solNet}`}
                {text.site ? ` · ${text.site}` : ''}
                {j ? <BridgeNote j={j} /> : null}
                {j?.error ? `. ${j.error}` : ''}
              </div>
            </div>
            <span className={`status ${status === 'confirmed' || status === 'sent' ? 'muted' : 'neg'}`}>{STATUS[status]}</span>
          </div>
        )
      })}
    </div>
  )
}

/** Network of an address by its format: 0x…, bc1/tb1/1/3…, T… (34), UQ/EQ… (48), t1/t3/tm/t2/tex1…, otherwise Solana. */
function chainOfAddress(a: string): ChainKind {
  if (/^0x/i.test(a)) return 'evm'
  if (/^t[13m2][1-9A-HJ-NP-Za-km-z]{33}$/.test(a) || /^tex(test)?1[02-9ac-hj-np-z]{38}$/i.test(a)) return 'zcash'
  if (/^(bc1|tb1)[a-z0-9]{8,}$/i.test(a) || /^[123mn][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a)) return 'bitcoin'
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) return 'tron'
  if (/^[UEk0][Qf][A-Za-z0-9_-]{46}$/.test(a) || /^-?[01]:[0-9a-fA-F]{64}$/.test(a)) return 'ton'
  return 'solana'
}
const BOOK_ICON: Record<ChainKind, string> = { solana: 'SOL', evm: 'ETH', bitcoin: 'BTC', tron: 'TRX', ton: 'TON', zcash: 'ZEC' }

/* ---------------- settings ---------------- */
type SettingsView = 'main' | 'book' | 'sites' | 'reveal' | 'mainnet' | 'password' | 'limits' | 'networks' | 'reset' | 'approvals' | 'tokens'
/** `root`: changes when the Settings tab is pressed again, which brings back the first page. */
function Settings({ s, reload, root = 0 }: { s: WalletState; reload: () => void; root?: number }) {
  const [view, setView] = useState<SettingsView>('main')
  const [err, setErr] = useState('')
  const pressed = useRef(root)
  useEffect(() => {
    if (pressed.current === root) return
    pressed.current = root
    setView('main')
  }, [root])
  const patch = (p: Record<string, unknown>, password?: string) => bg('settings', { patch: p, password }).then(reload, (e) => setErr(errText(e)))
  const back = () => setView('main')
  if (view === 'book') return <Book s={s} back={back} reload={reload} />
  if (view === 'reveal') return <Reveal back={back} />
  if (view === 'password') return <ChangePassword back={back} />
  if (view === 'limits') return <Limits s={s} back={back} reload={reload} />
  if (view === 'sites') return <Sites s={s} back={back} reload={reload} />
  if (view === 'networks') return <Networks2 s={s} back={back} reload={reload} />
  if (view === 'reset') return <ResetWallet back={back} />
  if (view === 'approvals') return <Approvals s={s} back={back} confirm={(p, done) => <Confirm p={p} back={done} done={done} />} />
  if (view === 'tokens') return <CustomTokens s={s} back={back} />
  if (view === 'mainnet')
    return (
      <div style={{ display: 'grid', gap: 12, paddingTop: 12 }}>
        <div className="big">Real money</div>
        <div className="muted">Transfers on mainnet cannot be undone. The wallet has not had an outside security audit yet, so keep only a small amount here, and keep your recovery phrase on paper only.</div>
        <button className="btn danger" onClick={() => patch({ mainnetEnabled: true, mainnet: true }).then(back)}>Turn on mainnet</button>
        <button className="btn" onClick={back}>Stay on testnets</button>
      </div>
    )
  const sites = Object.keys(s.sites).length
  const st = s.settings
  setUserChains(st.customChains as any, st.hiddenChains)
  const nets = chainsFor(st.mainnet).length + 4 - st.hiddenFamilies.length
  const link = (v: SettingsView, t: string, icon: (n?: number) => ReactNode, hint = '') => (
    <div key={v} className="opt link" onClick={() => setView(v)}>
      {icon(18)}
      <div className="grow t">{t}</div>
      {hint && <span className="dim">{hint}</span>}
      {I.next(16)}
    </div>
  )
  return (
    <div style={{ display: 'grid', gap: 18, paddingTop: 8 }}>
      {err && <Note level="block">{err}</Note>}
      <section>
        <div className="section">Networks</div>
        <div className="group">
          <div className="opt">
            {I.globe(18)}
            <div className="grow">
              <div className="t">Mainnet</div>
              <div className="dim">{st.mainnet ? 'Real money' : 'Testnets only'}</div>
            </div>
            <button className={`switch${st.mainnet ? ' on' : ''}`} aria-label="Mainnet" onClick={() => (st.mainnet ? patch({ mainnet: false }) : st.mainnetEnabled ? patch({ mainnet: true }) : setView('mainnet'))} />
          </div>
          {link('networks', 'Networks and custom RPC', I.network, `${nets} on`)}
          {!st.mainnet && (
            <div className="opt">
              {I.screen(18)}
              <div className="grow">
                <div className="t">Local Solana node</div>
                <div className="dim">For development: 127.0.0.1:18899</div>
              </div>
              <button className={`switch${st.localnet ? ' on' : ''}`} aria-label="Local node" onClick={() => patch({ localnet: !st.localnet })} />
            </div>
          )}
        </div>
      </section>
      <section>
        <div className="section">Security</div>
        <div className="group">
          <div className="opt">
            {I.lock(18)}
            <div className="grow t">Auto-lock</div>
            <Dropdown value={st.autoLockMinutes} options={[1, 5, 15, 30, 60, 240, 0].map((m) => ({ value: m, label: m === 0 ? 'When the browser closes' : m >= 60 ? `${m / 60} h` : `${m} min` }))} onChange={(m) => patch({ autoLockMinutes: m })} />
          </div>
          <div className="opt link" onClick={() => bg('lock').then(reload)}>
            {I.lock(18)}
            <div className="grow t">Lock now</div>
          </div>
          {link('limits', 'Transfer limits', I.gauge, 'password above')}
          {link('approvals', 'Approvals', I.shield, 'EVM')}
          {link('reveal', 'Recovery phrase', I.key)}
          {link('password', 'Change password', I.lock)}
        </div>
      </section>
      <section>
        <div className="section">Addresses and sites</div>
        <div className="group">
          {link('book', 'Contacts', I.book, `${s.book.length || 'empty'}`)}
          {link('sites', 'Connected sites', I.plug, `${sites || 'none'}`)}
          {link('tokens', 'Custom tokens', I.plus, 'by address')}
        </div>
      </section>
      <section>
        <div className="section">Appearance</div>
        <div className="group">
          <div className="opt">
            <ZoomSlider value={st.uiScale} onChange={(z) => patch({ uiScale: z })} />
          </div>
          <div className="opt">
            {I.eyeOff(18)}
            <div className="grow">
              <div className="t">Hide small balances</div>
              <div className="dim">Coins worth under $1</div>
            </div>
            <button className={`switch${st.hideSmall ? ' on' : ''}`} aria-label="Hide small balances" onClick={() => patch({ hideSmall: !st.hideSmall })} />
          </div>
          <div className="opt">
            {I.snow(18)}
            <div className="grow t">Winter theme</div>
            <button className={`switch${winterOn(st.winter) ? ' on' : ''}`} aria-label="Winter theme" onClick={() => patch({ winter: !winterOn(st.winter) })} />
          </div>
          <div className="opt">
            {I.sidebar(18)}
            <div className="grow">
              <div className="t">Side panel</div>
              <div className="dim">The wallet button opens it beside the site instead of in a small window</div>
            </div>
            <button className={`switch${st.sidePanel ? ' on' : ''}`} aria-label="Side panel" onClick={() => patch({ sidePanel: !st.sidePanel })} />
          </div>
        </div>
      </section>
      <section>
        <div className="section">About</div>
        <div className="group">
          <div className="opt">
            {I.info(18)}
            <div className="grow t">Version</div>
            <span className="dim">QWallet 0.2</span>
          </div>
          <CrashToggle />
          <div className="opt link danger-row" onClick={() => setView('reset')}>
            {I.trash(18)}
            <div className="grow t">Remove wallet from this browser</div>
          </div>
        </div>
      </section>
      <div className="dim center">Your key stays in this browser, encrypted with your password</div>
    </div>
  )
}

/** Networks: switch any of them off (fewer requests, faster), the Solana RPC, and own EVM networks by RPC. */
function Networks2({ s, back, reload }: { s: WalletState; back: () => void; reload: () => void }) {
  const st = s.settings
  const [err, setErr] = useState('')
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({ name: '', rpc: '', chainId: '', symbol: '', explorer: '', testnet: !st.mainnet, password: '' })
  const [busy, setBusy] = useState(false)
  const patch = (p: Record<string, unknown>, password?: string) => bg('settings', { patch: p, password }).then(reload, (e) => setErr(errText(e)))
  const families = [
    ['solana', 'Solana', 'solana'],
    ['bitcoin', 'Bitcoin', 'bitcoin'],
    ['tron', 'Tron', 'tron'],
    ['ton', 'TON', 'ton'],
    ['zcash', 'Zcash', 'zcash']
  ] as const
  const evm = [...EVM_CHAINS, ...st.customChains].filter((c) => c.testnet !== st.mainnet)
  const add = async () => {
    setBusy(true)
    setErr('')
    try {
      await bg('chain:add', { ...form, chainId: form.chainId ? Number(form.chainId) : undefined })
      setAdding(false)
      setForm({ name: '', rpc: '', chainId: '', symbol: '', explorer: '', testnet: !st.mainnet, password: '' })
      reload()
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <SubPage title="Networks" back={back}>
      <div className="muted">Networks you turn off are not checked, so the wallet opens faster. Showing {st.mainnet ? 'mainnets' : 'testnets'} now.</div>
      <div className="group">
        {families.map(([k, name, logo]) => (
          <div className="opt" key={k}>
            <img src={`logos/${logo}.png`} alt="" className="netlogo" />
            <div className="grow t">{name}</div>
            <button className={`switch${st.hiddenFamilies.includes(k) ? '' : ' on'}`} aria-label={name} onClick={() => patch({ hiddenFamilies: st.hiddenFamilies.includes(k) ? st.hiddenFamilies.filter((x) => x !== k) : [...st.hiddenFamilies, k] })} />
          </div>
        ))}
        {evm.map((c) => {
          const own = st.customChains.some((x) => x.id === c.id)
          const logo = logoUrl(`chain:${c.id}`)
          return (
            <div className="opt" key={c.id}>
              {logo ? <img src={logo} alt="" className="netlogo" /> : <span className="netlogo letter">{c.name.slice(0, 1)}</span>}
              <div className="grow">
                <div className="t">{c.name}</div>
                <div className="dim">{own ? `Custom network, ${c.native}, id ${c.id}` : `${c.native}, id ${c.id}`}</div>
              </div>
              {own && (
                <button className="ib" aria-label="Remove network" onClick={() => bg('chain:remove', { id: c.id }).then(reload, (e) => setErr(errText(e)))}>
                  {I.trash(16)}
                </button>
              )}
              <button className={`switch${st.hiddenChains.includes(c.id) ? '' : ' on'}`} aria-label={c.name} onClick={() => patch({ hiddenChains: st.hiddenChains.includes(c.id) ? st.hiddenChains.filter((x) => x !== c.id) : [...st.hiddenChains, c.id] })} />
            </div>
          )
        })}
      </div>
      {st.mainnetEnabled && <RpcField s={s} save={(url, password) => patch({ solMainRpc: url || undefined }, password)} />}
      {adding ? (
        <div className="group">
          <div className="opt" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
            <div className="t">Custom EVM network</div>
            <input className="input" placeholder="Name, for example Sonic" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input className="input" placeholder="RPC: https://…" value={form.rpc} onChange={(e) => setForm({ ...form, rpc: e.target.value })} spellCheck={false} />
            <div className="row2">
              <input className="input" placeholder="Chain ID (detected automatically)" inputMode="numeric" value={form.chainId} onChange={(e) => setForm({ ...form, chainId: e.target.value.replace(/\D/g, '') })} />
              <input className="input" placeholder="Coin, for example ETH" value={form.symbol} onChange={(e) => setForm({ ...form, symbol: e.target.value })} />
            </div>
            <input className="input" placeholder="Explorer: https://… (optional)" value={form.explorer} onChange={(e) => setForm({ ...form, explorer: e.target.value })} spellCheck={false} />
            <button className="ackrow" onClick={() => setForm({ ...form, testnet: !form.testnet })}>
              <span className={`switch${form.testnet ? ' on' : ''}`} />
              This is a testnet
            </button>
            <div className="dim">This node will build the preview of every transaction on the network, so adding it needs your password.</div>
            <input className="input" type="password" placeholder="Wallet password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <div className="row2">
              <button className="btn small" onClick={() => setAdding(false)}>Cancel</button>
              <button className="btn small primary" disabled={busy || !form.rpc || !form.password} onClick={add}>{busy ? 'Checking RPC…' : 'Add'}</button>
            </div>
          </div>
        </div>
      ) : (
        <button className="btn" onClick={() => setAdding(true)}>
          {I.plus(16, 'bold')} Add a custom network
        </button>
      )}
      {err && <Note level="block">{err}</Note>}
    </SubPage>
  )
}

/** Scale from 100 to 150%: the number follows the thumb, the page is zoomed when the thumb is let go
 *  (zooming during the drag would move the slider under the cursor). */
function ZoomSlider({ value, onChange }: { value: number; onChange: (z: number) => void }) {
  const [v, setV] = useState(Math.round(value * 100))
  useEffect(() => setV(Math.round(value * 100)), [value])
  const commit = () => v !== Math.round(value * 100) && onChange(v / 100)
  return (
    <div className="zoomrow grow">
      <div className="top">
        {I.zoom(18)}
        <div className="grow t">Scale</div>
        <span className="val">{v}%</span>
      </div>
      <input
        className="slider"
        type="range"
        min={100}
        max={150}
        step={5}
        value={v}
        aria-label="Interface scale"
        style={{ ['--fill' as any]: `${((v - 100) / 50) * 100}%` }}
        onChange={(e) => setV(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
      />
      <div className="marks">
        <span>100%</span>
        <span>125%</span>
        <span>150%</span>
      </div>
    </div>
  )
}

function ResetWallet({ back }: { back: () => void }) {
  const [p, setP] = useState('')
  const [err, setErr] = useState('')
  return (
    <SubPage title="Remove wallet" back={back}>
      <div className="muted">The encrypted key will be erased from this browser. You can get your money back only with the recovery phrase.</div>
      <input className="input" type="password" placeholder="Password" value={p} onChange={(e) => setP(e.target.value)} />
      {err && <Note level="block">{err}</Note>}
      <button className="btn danger" disabled={!p} onClick={() => bg('reset', { password: p }).then(() => location.reload(), (e) => setErr(errText(e)))}>
        Remove wallet from this browser
      </button>
    </SubPage>
  )
}

function SubPage({ title, back, children }: { title: string; back: () => void; children: ReactNode }) {
  return (
    <div style={{ display: 'grid', gap: 12, paddingTop: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button className="ib" onClick={back} aria-label="Back">
          {I.back()}
        </button>
        <div style={{ fontWeight: 650, fontSize: 16 }}>{title}</div>
      </div>
      {children}
    </div>
  )
}

function RpcField({ s, save }: { s: WalletState; save: (url: string, password?: string) => void }) {
  const [v, setV] = useState(s.settings.solMainRpc || '')
  const [password, setPassword] = useState('')
  const ok = !v || /^https:\/\/\S+$/.test(v.trim())
  // a new node builds every Solana preview: setting one needs the password (going back to the default does not)
  const needs = !!v.trim()
  return (
    <div className="group">
      <div className="opt" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
        <div className="t">Custom Solana RPC</div>
        <div className="dim">Optional. Shows all Solana tokens and positions. A free Helius key works: https://mainnet.helius-rpc.com/?api-key=…</div>
        <input className="input" placeholder="https://…" value={v} onChange={(e) => setV(e.target.value)} spellCheck={false} />
        {v !== (s.settings.solMainRpc || '') && (
          <>
            {needs && <input className="input" type="password" placeholder="Wallet password" value={password} onChange={(e) => setPassword(e.target.value)} />}
            <button className="btn small" disabled={!ok || (needs && !password)} onClick={() => (save(v.trim(), needs ? password : undefined), setPassword(''))}>
              Save
            </button>
          </>
        )}
      </div>
    </div>
  )
}

/** Sites that can see the wallet's address: a known app's logo (by its address, nothing is loaded from the site), since when. */
function Sites({ s, back, reload }: { s: WalletState; back: () => void; reload: () => void }) {
  const sites = Object.entries(s.sites).sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
  return (
    <SubPage title="Connected sites" back={back}>
      {!sites.length && <div className="empty">No sites connected.</div>}
      <div className="list">
        {sites.map(([o, v]) => {
          const d = dappOf(o)
          return (
          <div key={o} className="item" style={{ cursor: 'default' }}>
            {d?.slug ? (
              <TokenIcon symbol={d.name} icon={`https://icons.llamao.fi/icons/protocols/${d.slug}?w=64&h=64`} size={32} badge={false} />
            ) : (
              <span className="ticon" style={{ width: 32, height: 32 }}>
                <Favicon origin={o} />
              </span>
            )}
            <div className="grow">
              <div className="name">{new URL(o).host}</div>
              <div className="meta">{[[v.solana && 'Solana', v.evm && 'EVM'].filter(Boolean).join(' and '), connectedAgo(v.at)].filter(Boolean).join(' · ')}</div>
            </div>
            <button className="btn small" onClick={() => bg('sites:remove', { origin: o }).then(reload)}>Disconnect</button>
          </div>
          )
        })}
      </div>
    </SubPage>
  )
}

function Book({ s, back, reload }: { s: WalletState; back: () => void; reload: () => void }) {
  const [label, setLabel] = useState('')
  const [address, setAddress] = useState('')
  const [risk, setRisk] = useState<{ message: string } | null>(null)
  const [err, setErr] = useState('')
  const chain = chainOfAddress(address.trim())
  const add = async (acknowledge = false) => {
    setErr('')
    try {
      const r = await bg<any>('book:add', { chain, label, address, acknowledge })
      if (r.verdict) return setRisk(r.verdict)
      setRisk(null)
      setLabel('')
      setAddress('')
      reload()
    } catch (e) {
      setErr(errText(e))
    }
  }
  return (
    <SubPage title="Contacts" back={back}>
      <div className="muted">Add addresses from a trusted source, like the exchange website or the recipient, not from your transfer history.</div>
      <div className="list">
        {s.book.map((b: BookEntry) => (
          <div key={b.id} className="item" style={{ cursor: 'default' }}>
            <TokenIcon symbol={BOOK_ICON[b.chain]} size={30} badge={false} />
            <div className="grow">
              <div className="name">{b.label}</div>
              <div className="meta">{short(b.address)}</div>
            </div>
            <button className="ib" aria-label="Delete" onClick={() => bg('book:remove', { id: b.id }).then(reload)}>
              {I.x(16)}
            </button>
          </div>
        ))}
      </div>
      <input className="input" placeholder="Name" value={label} onChange={(e) => setLabel(e.target.value)} />
      <input className="input" placeholder="Address on any network" value={address} onChange={(e) => (setAddress(e.target.value), setRisk(null))} spellCheck={false} />
      {risk && (
        <>
          <Note level="block">{risk.message}</Note>
          <button className="btn danger" onClick={() => add(true)}>This is a different address, add anyway</button>
        </>
      )}
      {err && <Note level="block">{err}</Note>}
      <button className="btn primary" disabled={!label || !address} onClick={() => add(false)}>Add address</button>
    </SubPage>
  )
}

function Reveal({ back }: { back: () => void }) {
  const [p, setP] = useState('')
  const [w, setW] = useState<string[] | null>(null)
  const [err, setErr] = useState('')
  return (
    <SubPage title="Recovery phrase" back={back}>
      {w ? (
        <>
          <Note level="warn">Make sure no one can see or record your screen.</Note>
          <div className="words">
            {w.map((x, i) => (
              <div className="word" key={i}>
                <b>{i + 1}</b>
                {x}
              </div>
            ))}
          </div>
          <button className="btn" onClick={back}>Hide</button>
        </>
      ) : (
        <>
          <input className="input" type="password" placeholder="Password" value={p} onChange={(e) => setP(e.target.value)} />
          {err && <Note level="block">{err}</Note>}
          <button className="btn primary" disabled={!p} onClick={() => bg<{ words: string[] }>('reveal', { password: p }).then((r) => setW(r.words), (e) => setErr(errText(e)))}>
            Show
          </button>
        </>
      )}
    </SubPage>
  )
}

function ChangePassword({ back }: { back: () => void }) {
  const [old, setOld] = useState('')
  const [a, setA] = useState('')
  const [err, setErr] = useState('')
  const [ok, setOk] = useState(false)
  return (
    <SubPage title="Change password" back={back}>
      {ok ? (
        <Note level="ok">Password changed</Note>
      ) : (
        <>
          <input className="input" type="password" placeholder="Current password" value={old} onChange={(e) => setOld(e.target.value)} />
          <input className="input" type="password" placeholder="New password, 8+ characters" value={a} onChange={(e) => setA(e.target.value)} />
          {err && <Note level="block">{err}</Note>}
          <button className="btn primary" disabled={!old || a.length < 8} onClick={() => bg('changePassword', { password: old, next: a }).then(() => setOk(true), (e) => setErr(errText(e)))}>
            Change password
          </button>
        </>
      )}
    </SubPage>
  )
}

function Limits({ s, back, reload }: { s: WalletState; back: () => void; reload: () => void }) {
  const rows = useMemo(
    () => [
      { key: 'sol:SOL', label: 'SOL', logo: 'SOL', d: 9 },
      { key: 'sol:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', label: 'USDC on Solana', logo: 'USDC', d: 6 },
      { key: 'evm:native', label: 'ETH on all networks', logo: 'ETH', d: 18 },
      { key: 'bitcoin:BTC', label: 'BTC', logo: 'BTC', d: 8 },
      { key: 'tron:TRX', label: 'TRX', logo: 'TRX', d: 6 },
      { key: 'tron:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', label: 'USDT on Tron', logo: 'USDT', d: 6 },
      { key: 'ton:TON', label: 'TON', logo: 'TON', d: 9 },
      { key: 'zcash:ZEC', label: 'ZEC', logo: 'ZEC', d: 8 }
    ],
    []
  )
  const toUi = (raw: string | undefined, d: number) => (raw ? (Number(raw) / 10 ** d).toString() : '')
  const [vals, setVals] = useState(() => Object.fromEntries(rows.map((r) => [r.key, toUi(s.settings.limits[r.key], r.d)])))
  const [p, setP] = useState('')
  const [err, setErr] = useState('')
  const save = () => {
    try {
      const limits: Record<string, string> = { ...s.settings.limits }
      for (const r of rows) {
        const v = vals[r.key].trim()
        if (!v) delete limits[r.key]
        else {
          const [w, f = ''] = v.replace(',', '.').split('.')
          limits[r.key] = BigInt(w + f.padEnd(r.d, '0').slice(0, r.d)).toString()
        }
      }
      bg('settings', { patch: { limits }, password: p }).then(() => (reload(), back()), (e) => setErr(errText(e)))
    } catch (e) {
      setErr(errText(e))
    }
  }
  return (
    <SubPage title="Limits" back={back}>
      <div className="muted">If a transaction sends more than this amount, the wallet asks for your password again.</div>
      {rows.map((r) => (
        <div key={r.key} className="item" style={{ cursor: 'default', padding: '4px 0' }}>
          <TokenIcon symbol={r.logo} size={30} badge={false} />
          <div className="grow name">{r.label}</div>
          <input className="input" style={{ width: 120, minHeight: 38, textAlign: 'right' }} inputMode="decimal" value={vals[r.key]} placeholder="none" onChange={(e) => setVals({ ...vals, [r.key]: e.target.value })} />
        </div>
      ))}
      <input className="input" type="password" placeholder="Password to save" value={p} onChange={(e) => setP(e.target.value)} />
      {err && <Note level="block">{err}</Note>}
      <button className="btn primary" disabled={!p} onClick={save}>Save limits</button>
    </SubPage>
  )
}

