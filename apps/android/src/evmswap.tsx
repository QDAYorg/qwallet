// Swaps on Android: «You pay» and «You get» as network + token. Solana to Solana goes through Jupiter (as before);
// from an EVM network LI.FI swaps on that network or bridges to another EVM network or to Solana; from Solana LI.FI
// bridges to an EVM network, always to this wallet's own EVM address (a wallet without one gets no EVM networks in
// «You get», a wallet without a Solana address no Solana). Each step is a
// preview in the usual confirm screen and is signed after the fingerprint: an exact-amount approval first when the
// token needs one, then the swap. A preview whose quote runs out is fetched and shown again, never signed as it
// was. App.tsx hands in its own pieces (screen, rows, amount box, confirm, dropdown), so nothing here imports it.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { openInApp } from './links'
import { evmChain } from '@qwallet/core/evm/chains'
import { swapTokens } from '@qwallet/core/evm/swapList'
import { searchSwapTokens, type SwapHit } from '@qwallet/core/evm/swapSearch'
import type { JupQuoteView } from '@qwallet/core/sol/jupiter'
import { canSwapFrom, etaText, isEvmAddress, matchesToken, swapKey, SWAP_EVM_CHAINS, usdText, type SwapToken } from '@qwallet/core/evm/swapTokens'
import { Btn, C, chainLogo, Icon, Input, logo, Note, T, TokenIcon, type DropdownOption } from './ui'
import { kickBridges, prepareEvm, quoteEvm, sent, trim, waitApproval, type QuoteView } from './evmswap-flow'
import { activeRow, dropPending, prepareSwap, quoteSwap, searchTokens, swapLists, type Asset, type JournalEntry, type Preview, type Store } from './wallet'

const WSOL = 'So11111111111111111111111111111111111111112'
const SLIPPAGE_KEY = 'qwallet.swap.slippage'

/* ---------------- screens ---------------- */
export interface SwapUi {
  Screen: (p: { title?: string; back?: () => void; children: ReactNode; footer?: ReactNode }) => ReactNode
  Row: (p: { children: ReactNode; onPress?: () => void; first?: boolean }) => ReactNode
  Dim: (p: { children: ReactNode; style?: any }) => ReactNode
  AmountBox: (p: { label: string; value: string; onChange?: (v: string) => void; readOnly?: boolean; token?: { symbol: string; icon?: string; chain?: string; chainId?: number }; onToken?: () => void; left?: string; balance?: string; onMax?: () => void }) => ReactNode
  Confirm: (p: { p: Preview; done: () => void }) => ReactNode
  Dropdown: (p: { value: string; options: DropdownOption<string>[]; onChange: (v: string) => void }) => ReactNode
}
const SLIPPAGES = ['0.001', '0.003', '0.005', '0.01', '0.02', '0.03']
const err = (e: unknown) => String((e as Error)?.message || e)
const fmt = (x: string | number) => (Number(x) >= 1 ? trim(Number(x).toFixed(4)) : trim(String(x)))
/** A rate with enough digits to mean something: 2,450.12 / 3.5012 / 0.0004081 */
const rateText = (x: number) => (x >= 1000 ? x.toLocaleString('en-US', { maximumFractionDigits: 2 }) : x >= 1 ? trim(x.toFixed(4)) : trim(x.toFixed(Math.min(12, 3 - Math.floor(Math.log10(x))))))
const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const netName = (t: Pick<SwapToken, 'chain' | 'chainId'>) => (t.chain === 'solana' ? 'Solana' : evmChain(t.chainId!)?.name || `Network ${t.chainId}`)
const netKey = (t: Pick<SwapToken, 'chain' | 'chainId'>) => (t.chain === 'solana' ? 'solana' : String(t.chainId))
const tokenOf = (a: Asset): SwapToken => ({ chain: a.chain as 'solana' | 'evm', chainId: a.chainId, id: a.id, symbol: a.symbol, decimals: a.decimals, icon: a.icon })
/** The key the token screen opens the swap with. */
export const swapFromKey = (a: Asset) => swapKey(tokenOf(a))
/** Coins the swap can give: Solana and the EVM networks LI.FI serves whose nodes can simulate (not Avalanche). */
export const swappable = (a: Asset) => (a.chain === 'solana' || a.chain === 'evm') && canSwapFrom(tokenOf(a))
const uniq = <T extends SwapToken>(l: T[]) => l.filter((t, i) => l.findIndex((x) => swapKey(x) === swapKey(t)) === i)
function maxOf(a: Asset) {
  const keep = a.id === 'SOL' ? 1_000_000n : a.id === 'native' ? 10n ** 15n : 0n
  const v = BigInt(a.amount) > keep ? BigInt(a.amount) - keep : 0n
  const sv = v.toString().padStart(a.decimals + 1, '0')
  const frac = sv.slice(sv.length - a.decimals).replace(/0+$/, '')
  return sv.slice(0, sv.length - a.decimals) + (frac ? '.' + frac : '')
}
function defaultTo(from: SwapToken): SwapToken {
  const list = swapTokens(from.chain === 'solana' ? 'solana' : from.chainId!)
  return list.find((t) => t.symbol === 'USDC' && swapKey(t) !== swapKey(from)) || list[0]
}
type Quote = { kind: 'lifi'; v: QuoteView } | ({ kind: 'jup' } & JupQuoteView)

export function SwapScreen({ s, assets, back, initialFrom, ui }: { s: Store; assets: Asset[]; back: () => void; initialFrom?: string; ui: SwapUi }) {
  const { Screen, Row, Dim, AmountBox, Confirm, Dropdown } = ui
  const mainnet = s.settings.mainnet
  // money moves only from and to this wallet's own addresses
  const watching = activeRow(s)?.kind === 'watch'
  const can = { evm: !!s.evm && !watching, sol: !!s.sol && !watching }
  const held = useMemo(() => assets.filter((a) => (a.chain === 'solana' || a.chain === 'evm') && BigInt(a.amount) > 0n && canSwapFrom(tokenOf(a))).sort((x, y) => (y.usd || 0) - (x.usd || 0)), [assets])
  // «You pay» lists every token of those networks, held or not: any pair can be quoted, only a swap needs the funds
  const fromNets = [...(can.sol ? ['solana'] : []), ...(can.evm ? SWAP_EVM_CHAINS.filter((id) => evmChain(id) && canSwapFrom({ chain: 'evm', chainId: id })).map(String) : [])]
  const [from, setFrom] = useState<SwapToken | undefined>(() => {
    const a = (initialFrom && held.find((x) => swapFromKey(x) === initialFrom)) || held[0]
    if (a) return tokenOf(a)
    return fromNets.length ? swapTokens(fromNets[0] === 'solana' ? 'solana' : Number(fromNets[0]))[0] : undefined
  })
  const fromKey = from ? swapKey(from) : ''
  const fromAsset = from && assets.find((a) => (a.chain === 'solana' || a.chain === 'evm') && swapFromKey(a) === fromKey)
  const [to, setTo] = useState<SwapToken | undefined>(() => (from ? defaultTo(from) : undefined))
  const [amount, setAmount] = useState('')
  const [slippage, setSlippage] = useState('0.005')
  /** the rate row reads «1 to-coin = x from-coin» after a tap */
  const [inverse, setInverse] = useState(false)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [quoting, setQuoting] = useState(false)
  const [pick, setPick] = useState<null | 'from' | 'to'>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [step, setStep] = useState<'approve' | 'swap'>('swap')
  const [waiting, setWaiting] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const refreshes = useRef(0)
  const jupiter = from?.chain === 'solana' && to?.chain === 'solana'

  useEffect(() => {
    void AsyncStorage.getItem(SLIPPAGE_KEY).then((v) => v && SLIPPAGES.includes(v) && setSlippage(v), () => undefined)
    kickBridges()
  }, [])
  // «You get» follows a new «You pay» only when it cannot stay: the same token, or a network without an address here
  useEffect(() => {
    if (from && (!to || swapKey(to) === swapKey(from) || !can[to.chain === 'solana' ? 'sol' : 'evm'])) setTo(defaultTo(from))
  }, [fromKey])
  const valid = !!from && /^\d+(\.\d+)?$/.test(amount) && Number(amount) > 0 && (amount.split('.')[1]?.length || 0) <= from.decimals
  // the quote is shown either way; only the swap itself needs the balance
  const tooMuch = valid && Number(amount) > Number(fromAsset?.ui || 0)
  useEffect(() => {
    setQuote(null)
    setError('')
    if (!mainnet || !from || !to || !valid) return
    setQuoting(true)
    let live = true
    const h = setTimeout(() => {
      const p: Promise<Quote> = jupiter ? quoteSwap(s, from, { id: to.id === 'SOL' ? WSOL : to.id, decimals: to.decimals }, amount).then((r) => ({ kind: 'jup', ...r })) : quoteEvm(s, from, to, amount, Number(slippage)).then((v) => ({ kind: 'lifi', v }))
      p.then((q) => live && setQuote(q), (e) => live && setError(err(e))).finally(() => live && setQuoting(false))
    }, 500)
    return () => ((live = false), clearTimeout(h))
  }, [amount, fromKey, to && swapKey(to), slippage, mainnet])

  const prepare = async (): Promise<{ step: 'approve' | 'swap'; preview: Preview }> => (jupiter ? { step: 'swap', preview: await prepareSwap(s, fromAsset!, to!.id === 'SOL' ? WSOL : to!.id, amount) } : prepareEvm(s, from!, to!, amount, Number(slippage)))
  const show = (r: { step: 'approve' | 'swap'; preview: Preview }) => (setStep(r.step), setPreview(r.preview))
  const go = async () => {
    setBusy(true)
    setError('')
    refreshes.current = 0
    try {
      show(await prepare())
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }
  // the quote of a shown preview runs out: take it back (unless it is being signed right now) and show a fresh one
  useEffect(() => {
    if (!preview || preview.level === 'block') return
    const t = setTimeout(async () => {
      if (!dropPending(preview.id)) return
      if (++refreshes.current > 4) {
        setPreview(null)
        setError('The quote is out of date. Tap "Review swap" again')
        return
      }
      try {
        const r = await prepare()
        show({ ...r, preview: { ...r.preview, flags: [{ level: 'info', message: 'The quote has changed: check the amounts again' }, ...r.preview.flags] } })
      } catch (e) {
        setPreview(null)
        setError(err(e))
      }
    }, Math.max(1000, preview.expiresAt - Date.now() - 1500))
    return () => clearTimeout(t)
  }, [preview?.id])
  // the confirm screen ends with "Done" or "Cancel": a sent approval moves on to the swap, a sent swap closes the
  // screen, a cancelled or failed step returns to the form
  const done = async () => {
    const p = preview!
    const wasPending = dropPending(p.id)
    if (!(step === 'approve' && sent.has(p.id))) {
      // a Solana transaction (Jupiter, or a bridge out of Solana) is one step: once taken, the screen closes
      if (sent.has(p.id) || (from?.chain === 'solana' && !wasPending)) back()
      else setPreview(null)
      return
    }
    setPreview(null)
    setWaiting('Approval sent. Waiting for the network to confirm…')
    try {
      if ((await waitApproval(p.id)) !== 'confirmed') throw new Error('The approval failed on the network. The swap has not started')
      setWaiting('Approval confirmed. Preparing the swap…')
      show(await prepare())
    } catch (e) {
      setError(err(e))
    } finally {
      setWaiting('')
    }
  }

  if (preview) return <Confirm key={preview.id} p={preview} done={() => void done()} />
  if (pick === 'from' && fromNets.length)
    return (
      <TokenPicker
        title="You pay"
        nets={from?.chain === 'solana' ? fromNets : [...fromNets.filter((n) => n !== 'solana'), ...fromNets.filter((n) => n === 'solana')]}
        start={from ? netKey(from) : fromNets[0]}
        held={assets}
        ui={ui}
        back={() => setPick(null)}
        onPick={(t) => (setFrom(t), setPick(null))}
      />
    )
  if (pick === 'to' && from) {
    // Solana (Jupiter inside it, LI.FI from EVM) and every LI.FI EVM network, where this wallet has an address
    const evmNets = can.evm ? SWAP_EVM_CHAINS.filter((id) => evmChain(id)).map(String) : []
    const solNet = can.sol || from.chain === 'solana' ? ['solana'] : []
    const nets = from.chain === 'solana' ? [...solNet, ...evmNets] : [...evmNets, ...solNet]
    return <TokenPicker title="You get" nets={nets} start={to && nets.includes(netKey(to)) ? netKey(to) : netKey(from)} exclude={fromKey} held={assets} ui={ui} back={() => setPick(null)} onPick={(t) => (setTo(t), setPick(null))} />
  }

  const price = fromAsset && fromAsset.usd !== undefined && Number(fromAsset.ui) > 0 ? fromAsset.usd / Number(fromAsset.ui) : undefined
  const out = quote ? (quote.kind === 'jup' ? fmt(quote.out) : quote.v.out) : quoting ? '…' : ''
  const rate = quote && Number(amount) ? Number(quote.kind === 'jup' ? quote.out : quote.v.out) / Number(amount) : undefined
  const canFlip = !!from && !!to && fromNets.includes(netKey(to))
  const flip = () => {
    if (!from || !to || !canFlip) return
    setFrom(to)
    setTo(from)
    setAmount(out && out !== '…' ? out : '')
  }
  const lifi = quote?.kind === 'lifi' ? quote.v : null
  const payUsd = price && Number(amount) ? Number(amount) * price : lifi?.fromUsd
  const kv = (k: string, v: ReactNode) => (
    <View key={k} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 26 }}>
      <Dim style={{ fontSize: 14 }}>{k}</Dim>
      <View style={{ flex: 1, alignItems: 'flex-end' }}>{typeof v === 'string' ? <T style={{ fontSize: 14.5, textAlign: 'right' }}>{v}</T> : v}</View>
    </View>
  )
  return (
    <Screen
      title="Swap"
      back={back}
      footer={<Btn primary title={!mainnet ? 'Mainnet only' : waiting ? 'Waiting for the network…' : busy ? 'Preparing the swap…' : !valid ? 'Enter an amount' : quoting ? 'Finding the best rate…' : tooMuch ? `Not enough ${from?.symbol || 'funds'}` : 'Review swap'} disabled={!mainnet || busy || !!waiting || !quote || tooMuch || !!lifi?.blocked} onPress={go} />}
    >
      <View style={{ gap: 6 }}>
        <AmountBox label="You pay" value={amount} onChange={setAmount} token={from ? { symbol: from.symbol, icon: from.icon, chain: from.chain, chainId: from.chainId } : undefined} onToken={fromNets.length ? () => setPick('from') : undefined} left={payUsd && Number(amount) ? `≈ $${money(payUsd)}` : from ? netName(from) : ''} balance={from ? `${fromAsset ? trim(fromAsset.ui) : '0'} ${from.symbol}` : undefined} onMax={fromAsset && BigInt(fromAsset.amount) > 0n ? () => setAmount(maxOf(fromAsset)) : undefined} />
        <Pressable onPress={flip} disabled={!canFlip} style={{ alignSelf: 'center', marginVertical: -25, zIndex: 2, width: 44, height: 44, borderRadius: 22, borderWidth: 4, borderColor: C.bg, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center', opacity: canFlip ? 1 : 0.6 }}>
          <Icon name="flip" size={18} color={C.text} weight="bold" />
        </Pressable>
        <AmountBox
          label="You get"
          value={out}
          readOnly
          token={to ? { symbol: to.symbol, icon: to.icon, chain: to.chain, chainId: to.chainId } : undefined}
          onToken={from ? () => setPick('to') : undefined}
          left={lifi?.toUsd ? `≈ $${money(lifi.toUsd)}` : to ? netName(to) : ''}
          balance={to && from && netKey(to) !== netKey(from) ? `to ${netName(to)}` : quote?.kind === 'jup' && quote.impact > 0.005 ? `Price impact ${(quote.impact * 100).toFixed(1)}%` : undefined}
        />
      </View>
      {mainnet && from && to ? (
        <View style={{ gap: 8, paddingHorizontal: 2 }}>
          {rate !== undefined && rate > 0
            ? kv(
                'Rate',
                <Pressable onPress={() => setInverse((v) => !v)} hitSlop={8} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <T style={{ fontSize: 14.5, textAlign: 'right' }}>{inverse ? `1 ${to.symbol} ≈ ${rateText(1 / rate)} ${from.symbol}` : `1 ${from.symbol} ≈ ${rateText(rate)} ${to.symbol}`}</T>
                  <Icon name="flip" size={13} color={C.text3} weight="bold" />
                </Pressable>
              )
            : null}
          {lifi ? kv('Minimum', `${lifi.min} ${to.symbol}`) : null}
          {lifi ? kv(lifi.crossChain ? 'Bridge' : 'Route', `${lifi.toolName}${lifi.crossChain ? `, ${etaText(lifi.durationSec, true)}` : ''}`) : null}
          {lifi ? kv('Fees', `gas ${usdText(lifi.gasUsd)}${lifi.feeUsd ? ` + ${lifi.crossChain ? 'bridge' : 'service'} ${usdText(lifi.feeUsd)}` : ''}`) : null}
          {jupiter && quote?.kind === 'jup' && quote.min ? kv('Minimum', `${fmt(quote.min)} ${to.symbol}`) : null}
          {jupiter ? kv('Route', quote?.kind === 'jup' ? `Jupiter: ${quote.route}` : 'Jupiter') : null}
          {jupiter && quote?.kind === 'jup' && (quote.networkSol !== undefined || quote.feePct !== undefined)
            ? kv('Fees', [quote.networkSol !== undefined ? `network ${+quote.networkSol.toPrecision(2)} SOL` : '', quote.feePct ? `Jupiter ${+quote.feePct.toFixed(2)}%` : ''].filter(Boolean).join(' + ') || 'none')
            : null}
          {jupiter
            ? kv('Slippage', quote?.kind === 'jup' && quote.slippage !== undefined ? `Auto, ${+(quote.slippage * 100).toFixed(2)}%` : 'Auto')
            : kv('Slippage', <Dropdown value={slippage} options={SLIPPAGES.map((v) => ({ value: v, label: `${+(Number(v) * 100).toFixed(1)}%` }))} onChange={(v) => (setSlippage(v), void AsyncStorage.setItem(SLIPPAGE_KEY, v).catch(() => undefined))} />)}
        </View>
      ) : null}
      {waiting ? <Note text={waiting} /> : null}
      {!mainnet ? <Note text="Swaps only work on mainnet. You can turn it on in settings." /> : null}
      {!fromNets.length ? <Note text={watching ? 'A watch-only wallet cannot swap.' : 'Swaps work from Solana and EVM networks, and this wallet has no address there.'} /> : null}
      {!jupiter && Number(slippage) > 0.01 ? <Note level="warn" text={`High slippage: the rate can move ${+(Number(slippage) * 100).toFixed(1)}% against you`} /> : null}
      {lifi?.blocked ? <Note level="block" text={lifi.blocked} /> : null}
      {error ? <Note level="block" text={error} /> : null}
    </Screen>
  )
}

/**
 * «You pay» and «You get»: the network, then own tokens there, the common ones, and on Solana the ones trading now;
 * search. Tokens are listed whether this wallet holds them or not.
 */
function TokenPicker({ title, nets, start, exclude, held, ui, back, onPick }: { title: string; nets: string[]; start: string; exclude?: string; held: Asset[]; ui: SwapUi; back: () => void; onPick: (t: SwapToken) => void }) {
  const { Screen, Row, Dim, Dropdown } = ui
  const [net, setNet] = useState(() => (nets.includes(start) ? start : nets[0]))
  const [q, setQ] = useState('')
  const [found, setFound] = useState<SwapHit[] | null>(null)
  const [top, setTop] = useState<SwapToken[]>([])
  const sol = net === 'solana'
  const fromKey = exclude
  const toSwap = (t: { id: string; symbol: string; decimals: number; icon?: string; name?: string }): SwapToken => ({ chain: 'solana', id: t.id === WSOL ? 'SOL' : t.id, symbol: t.symbol, decimals: t.decimals, icon: t.icon, name: t.name })
  useEffect(() => {
    setTop([])
    if (sol) swapLists().then((l) => setTop([...l.majors, ...l.top].map(toSwap)), () => undefined)
  }, [sol])
  const mine = held.filter((a) => BigInt(a.amount) > 0n && netKey(tokenOf(a)) === net).map(tokenOf)
  const common = swapTokens(sol ? 'solana' : Number(net))
  useEffect(() => {
    setFound(null)
    const text = q.trim()
    if (!text) return
    const local = [...mine, ...common, ...top].filter((t) => matchesToken(t, text))
    const h = setTimeout(async () => {
      let more: SwapHit[] = []
      if (sol) more = (await searchTokens(text).catch(() => [])).slice(0, 20).map(toSwap)
      // the network's own search (ticker, name, contract address) unless a coin here has exactly that ticker
      else if (isEvmAddress(text) || !local.some((t) => t.symbol.toLowerCase() === text.toLowerCase())) more = await searchSwapTokens(Number(net), text).catch(() => [])
      setFound(uniq([...local, ...more]))
    }, 300)
    return () => clearTimeout(h)
  }, [q, net])
  const shown = (l: SwapHit[]) => uniq(l).filter((t) => swapKey(t) !== fromKey)
  const mineKeys = new Set(mine.map(swapKey))
  // a token found by the search (not the wallet's own or a common one) shows its short address: fakes copy names
  const listedKeys = new Set([...mine, ...common].map(swapKey))
  const rows = (l: SwapHit[], balance?: boolean) =>
    l.map((t, i) => (
      // a token without a route or a likely fake is listed with the reason and cannot be picked
      <Row key={swapKey(t)} first={i === 0} onPress={t.blocked ? undefined : () => onPick(t)}>
        <View style={{ opacity: t.blocked ? 0.5 : 1 }}>
          <TokenIcon symbol={t.symbol} icon={t.icon} chain={t.chain} chainId={t.chainId} size={36} />
        </View>
        <View style={{ flex: 1 }}>
          <T w="s" style={t.blocked ? { color: C.text2 } : undefined}>
            {t.symbol}
          </T>
          <T numberOfLines={1} style={{ color: C.text3, fontSize: 13 }}>
            {t.name || netName(t)}
            {t.chain === 'evm' && t.id !== 'native' && !listedKeys.has(swapKey(t)) ? ` · ${t.id.slice(0, 6)}…${t.id.slice(-4)}` : ''}
          </T>
          {t.blocked ? <T style={{ color: C.text2, fontSize: 13 }}>{t.blocked}</T> : null}
        </View>
        {balance ? <T w="s">{trim(held.find((a) => swapKey(tokenOf(a)) === swapKey(t))?.ui || '')}</T> : null}
      </Row>
    ))
  const others = shown(common).filter((t) => !mineKeys.has(swapKey(t)))
  const trading = sol ? shown(top).filter((t) => !mineKeys.has(swapKey(t)) && !common.some((c) => swapKey(c) === swapKey(t))) : []
  return (
    <Screen title={title} back={back}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <Dim style={{ fontSize: 14, marginTop: 10 }}>Network</Dim>
        <Dropdown value={net} options={nets.map((n) => ({ value: n, label: n === 'solana' ? 'Solana' : evmChain(Number(n))!.name, icon: logo(n === 'solana' ? 'solana' : chainLogo('evm', Number(n))) }))} onChange={(v) => (setNet(v), setQ(''))} />
      </View>
      <Input placeholder={sol ? 'Token name, ticker or address' : 'Name, ticker or 0x… address'} value={q} onChangeText={setQ} />
      {q.trim() ? (
        <View>
          {!found ? <ActivityIndicator color={C.text2} style={{ paddingVertical: 16 }} /> : null}
          {found?.length === 0 ? <Dim>Nothing found</Dim> : null}
          {found ? rows(shown(found)) : null}
        </View>
      ) : (
        <>
          {shown(mine).length ? (
            <View>
              <Dim>Your tokens</Dim>
              {rows(shown(mine), true)}
            </View>
          ) : null}
          {others.length ? (
            <View>
              <Dim>Popular</Dim>
              {rows(others)}
            </View>
          ) : null}
          {trading.length ? (
            <View>
              <Dim>Trading now</Dim>
              {rows(trading)}
            </View>
          ) : null}
        </>
      )}
    </Screen>
  )
}

/** In the history: where a bridge transfer is, and the receiving transaction once the bridge has sent it. */
export function BridgeNote({ j }: { j: JournalEntry }) {
  useEffect(() => void (j.bridge && j.status === 'sent' && kickBridges()), [j.status])
  if (!j.bridge) return null
  if (j.dest?.explorer)
    return (
      <>
        {', '}
        <T onPress={() => openInApp(j.dest!.explorer)} style={{ color: C.text2, fontSize: 13, textDecorationLine: 'underline' }}>
          received on {j.bridge.toNetwork}
        </T>
      </>
    )
  return j.status === 'sent' ? <>{`, bridging to ${j.bridge.toNetwork}`}</> : null
}
