// The swap screen: «You pay» and «You get» as network + token. Solana to Solana goes through Jupiter (as before);
// from an EVM network LI.FI swaps on that network or bridges to another EVM network or to Solana; from Solana LI.FI
// bridges to an EVM network, always to this wallet's own EVM address (a wallet without one gets no EVM networks in
// «You get», a wallet without a Solana address no Solana). Every step is
// shown in the usual confirm screen: an exact-amount approval first when the token needs one, then the swap. A
// preview whose quote expires is fetched and shown again, never signed as it was. App.tsx hands in its own pieces
// (page, notes, amount box, confirm, dropdown), so this file needs nothing back from it.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { evmChain } from '@qwallet/core/evm/chains'
import { swapTokens } from '@qwallet/core/evm/swapList'
import { canSwapFrom, etaText, isEvmAddress, matchesToken, swapKey, SWAP_EVM_CHAINS, usdText, type SwapToken } from '@qwallet/core/evm/swapTokens'
import type { SwapHit } from '@qwallet/core/evm/swapSearch'
import type { JupQuoteView } from '@qwallet/core/sol/jupiter'
import { bg, type Asset, type Preview, type WalletState } from '../shared'
import type { QuoteView } from '../evmswap'
import { swapFromKey } from './swapLinks'
import { I, networkLogo, TokenIcon, type DropdownOption } from './ui'

export interface SwapUi {
  Page: (p: { title: string; back?: () => void; children: ReactNode; footer?: ReactNode }) => ReactNode
  Note: (p: { level?: string; children: ReactNode }) => ReactNode
  AmountBox: (p: { label: string; value: string; onChange?: (v: string) => void; readOnly?: boolean; token?: { symbol: string; icon?: string; chain?: string; chainId?: number }; onToken?: () => void; left?: ReactNode; right?: ReactNode }) => ReactNode
  Confirm: (p: { p: Preview; back: () => void; done: () => void; onDecided?: () => void }) => ReactNode
  Dropdown: (p: { value: string; options: DropdownOption<string>[]; onChange: (v: string) => void }) => ReactNode
}

const WSOL = 'So11111111111111111111111111111111111111112'
const SLIPPAGES = ['0.001', '0.003', '0.005', '0.01', '0.02', '0.03']
const errText = (e: unknown) => String((e as Error)?.message || e)
const trim = (ui: string) => (ui.includes('.') ? ui.replace(/(\.\d{0,6})\d*$/, '$1').replace(/0+$/, '').replace(/\.$/, '') : ui)
const fmt = (x: string | number) => (Number(x) >= 1 ? trim(Number(x).toFixed(4)) : trim(String(x)))
/** A rate with enough digits to mean something: 2,450.12 / 3.5012 / 0.0004081 */
const rateText = (x: number) => (x >= 1000 ? x.toLocaleString('en-US', { maximumFractionDigits: 2 }) : x >= 1 ? trim(x.toFixed(4)) : trim(x.toFixed(Math.min(12, 3 - Math.floor(Math.log10(x))))))
const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const netName = (t: Pick<SwapToken, 'chain' | 'chainId'>) => (t.chain === 'solana' ? 'Solana' : evmChain(t.chainId!)?.name || `Network ${t.chainId}`)
const netKey = (t: Pick<SwapToken, 'chain' | 'chainId'>) => (t.chain === 'solana' ? 'solana' : String(t.chainId))
const tokenOf = (a: Asset): SwapToken => ({ chain: a.chain as 'solana' | 'evm', chainId: a.chainId, id: a.id, symbol: a.symbol, decimals: a.decimals, icon: a.icon, name: a.name })
/** Everything minus a little of the network coin left for fees. */
function maxOf(a: Asset) {
  const keep = a.id === 'SOL' ? 1_000_000n : a.id === 'native' ? 10n ** 15n : 0n
  const v = BigInt(a.amount) > keep ? BigInt(a.amount) - keep : 0n
  const sv = v.toString().padStart(a.decimals + 1, '0')
  const frac = sv.slice(sv.length - a.decimals).replace(/0+$/, '')
  return sv.slice(0, sv.length - a.decimals) + (frac ? '.' + frac : '')
}
/** A token for «You get» that is not the one given away: USDC of that network, or its coin when USDC is given. */
function defaultTo(from: SwapToken): SwapToken {
  const list = swapTokens(from.chain === 'solana' ? 'solana' : from.chainId!)
  return list.find((t) => t.symbol === 'USDC' && swapKey(t) !== swapKey(from)) || list[0]
}

type Quote = { kind: 'lifi'; v: QuoteView } | ({ kind: 'jup' } & JupQuoteView)

export function SwapScreen({ s, assets, back, initialFrom, ui }: { s: WalletState; assets: Asset[]; back: () => void; initialFrom?: string; ui: SwapUi }) {
  const { Page, Note, AmountBox, Confirm, Dropdown } = ui
  const mainnet = s.settings.mainnet
  // money moves only from and to this wallet's own addresses
  const can = { evm: !!s.evm && s.kind !== 'watch', sol: !!s.sol && s.kind !== 'watch' }
  // own coins that can be given: on Solana and on EVM networks that LI.FI serves and whose nodes can simulate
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
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const refreshes = useRef(0)
  const jupiter = from?.chain === 'solana' && to?.chain === 'solana'

  useEffect(() => void bg<number>('evmswap:slippage').then((v) => setSlippage(String(v)), () => undefined), [])
  // «You get» follows a new «You pay» only when it cannot stay: the same token, or a network without an address here
  useEffect(() => {
    if (from && (!to || swapKey(to) === swapKey(from) || !can[to.chain === 'solana' ? 'sol' : 'evm'])) setTo(defaultTo(from))
  }, [fromKey])

  const valid = (() => {
    try {
      return !!from && Number(amount) > 0 && /^\d+(\.\d+)?$/.test(amount) && (amount.split('.')[1]?.length || 0) <= from.decimals
    } catch {
      return false
    }
  })()
  // the quote is shown either way; only the swap itself needs the balance
  const tooMuch = valid && Number(amount) > Number(fromAsset?.ui || 0)
  useEffect(() => {
    setQuote(null)
    setErr('')
    if (!mainnet || !from || !to || !valid) return
    setQuoting(true)
    let live = true
    const h = setTimeout(() => {
      const p: Promise<Quote> = jupiter
        ? bg<JupQuoteView>('quote', { inputMint: from.id, outputMint: to.id === 'SOL' ? WSOL : to.id, amount, decimals: from.decimals, outDecimals: to.decimals }).then((r) => ({ kind: 'jup', ...r }))
        : bg<QuoteView>('evmswap:quote', { from, to, amount, slippage: Number(slippage) }).then((v) => ({ kind: 'lifi', v }))
      p.then((q) => live && setQuote(q), (e) => live && setErr(errText(e))).finally(() => live && setQuoting(false))
    }, 500)
    return () => ((live = false), clearTimeout(h))
  }, [amount, fromKey, to && swapKey(to), slippage, mainnet])

  const prepare = async (): Promise<{ step: 'approve' | 'swap'; preview: Preview }> => {
    if (jupiter) return { step: 'swap', preview: await bg<Preview>('prepareSwap', { inputMint: from!.id, outputMint: to!.id === 'SOL' ? WSOL : to!.id, amount, decimals: from!.decimals }) }
    return bg('evmswap:prepare', { from, to, amount, slippage: Number(slippage) })
  }
  const go = async () => {
    setBusy(true)
    setErr('')
    refreshes.current = 0
    try {
      const r = await prepare()
      setStep(r.step)
      setPreview(r.preview)
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  // the quote of a shown preview runs out: take it back (unless it is being signed right now) and show a fresh one
  useEffect(() => {
    if (!preview?.expiresAt || preview.level === 'block') return
    const t = setTimeout(async () => {
      if (!(await bg<boolean>('evmswap:retire', { id: preview.id }).catch(() => false))) return
      if (++refreshes.current > 4) {
        setPreview(null)
        setErr('The quote expired. Press "Review swap" again')
        return
      }
      try {
        const r = await prepare()
        setStep(r.step)
        setPreview({ ...r.preview, flags: [{ level: 'info', message: 'The quote changed: check the amounts again' }, ...r.preview.flags] })
      } catch (e) {
        setPreview(null)
        setErr(errText(e))
      }
    }, Math.max(1000, preview.expiresAt - Date.now() - 1500))
    return () => clearTimeout(t)
  }, [preview?.id])
  // the approval landed: the swap is quoted and checked again with the new allowance
  const afterApproval = async (id: string) => {
    setPreview(null)
    setWaiting('Approval sent. Waiting for the network to confirm…')
    try {
      const st = await bg<string>('evmswap:wait', { id })
      if (st !== 'confirmed') throw new Error('The approval failed on the network. The swap did not start')
      setWaiting('Approval confirmed. Preparing swap…')
      const r = await prepare()
      setStep(r.step)
      setPreview(r.preview)
    } catch (e) {
      setErr(errText(e))
    } finally {
      setWaiting('')
    }
  }

  if (preview)
    return <Confirm key={preview.id} p={preview} back={() => (void bg('reject', { id: preview.id }), setPreview(null))} done={back} onDecided={step === 'approve' ? () => void afterApproval(preview.id) : undefined} />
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
  return (
    <Page
      title="Swap"
      back={back}
      footer={
        <button className="btn primary" disabled={!mainnet || busy || !!waiting || !quote || tooMuch || !!lifi?.blocked} onClick={go}>
          {!mainnet ? 'Mainnet only' : waiting ? 'Waiting for the network…' : busy ? 'Preparing swap…' : !valid ? 'Enter an amount' : quoting ? 'Finding the best rate…' : tooMuch ? `Not enough ${from?.symbol || 'funds'}` : 'Review swap'}
        </button>
      }
    >
      <div className="swapstack">
        <AmountBox
          label="You pay"
          value={amount}
          onChange={setAmount}
          token={from ? { symbol: from.symbol, icon: from.icon, chain: from.chain, chainId: from.chainId } : undefined}
          onToken={fromNets.length ? () => setPick('from') : undefined}
          left={payUsd && Number(amount) ? `≈ $${money(payUsd)}` : from ? netName(from) : ''}
          right={
            from && (
              <>
                {fromAsset ? trim(fromAsset.ui) : '0'} {from.symbol}
                {fromAsset && BigInt(fromAsset.amount) > 0n && (
                  <button className="linkbtn" onClick={() => setAmount(maxOf(fromAsset))}>
                    Max
                  </button>
                )}
              </>
            )
          }
        />
        <button className="flip" onClick={flip} disabled={!canFlip} aria-label="Reverse">
          {I.flip(18, 'bold')}
        </button>
        <AmountBox
          label="You get"
          value={out}
          readOnly
          token={to ? { symbol: to.symbol, icon: to.icon, chain: to.chain, chainId: to.chainId } : undefined}
          onToken={from ? () => setPick('to') : undefined}
          left={lifi?.toUsd ? `≈ $${money(lifi.toUsd)}` : to ? netName(to) : ''}
          right={to && from && netKey(to) !== netKey(from) ? `to ${netName(to)}` : quote?.kind === 'jup' && quote.impact > 0.005 ? <span className={quote.impact > 0.02 ? 'neg' : ''}>Price impact {(quote.impact * 100).toFixed(1)}%</span> : undefined}
        />
      </div>
      {mainnet && from && to && (
        <div className="kv" style={{ background: 'none', border: 0, padding: '2px 4px', gridTemplateColumns: '120px 1fr', alignItems: 'center' }}>
          {rate !== undefined && rate > 0 && (
            <>
              <span>Rate</span>
              <span>
                <button className="linkbtn ratebtn" onClick={() => setInverse((v) => !v)} title="Show the other way round">
                  {inverse ? `1 ${to.symbol} ≈ ${rateText(1 / rate)} ${from.symbol}` : `1 ${from.symbol} ≈ ${rateText(rate)} ${to.symbol}`}
                  {I.flip(13, 'bold')}
                </button>
              </span>
            </>
          )}
          {lifi && (
            <>
              <span>Minimum</span>
              <span>
                {lifi.min} {to.symbol}
              </span>
              <span>{lifi.crossChain ? 'Bridge' : 'Route'}</span>
              <span>
                {lifi.toolName}
                {lifi.crossChain ? `, ${etaText(lifi.durationSec, true)}` : ''}
              </span>
              <span>Fees</span>
              <span>
                gas {usdText(lifi.gasUsd)}
                {lifi.feeUsd ? ` + ${lifi.crossChain ? 'bridge' : 'service'} ${usdText(lifi.feeUsd)}` : ''}
              </span>
            </>
          )}
          {jupiter ? (
            <>
              {quote?.kind === 'jup' && quote.min && (
                <>
                  <span>Minimum</span>
                  <span>
                    {fmt(quote.min)} {to.symbol}
                  </span>
                </>
              )}
              <span>Route</span>
              <span>{quote?.kind === 'jup' ? `Jupiter: ${quote.route}` : 'Jupiter'}</span>
              {quote?.kind === 'jup' && (quote.networkSol !== undefined || quote.feePct !== undefined) && (
                <>
                  <span>Fees</span>
                  <span>{[quote.networkSol !== undefined ? `network ${+quote.networkSol.toPrecision(2)} SOL` : '', quote.feePct ? `Jupiter ${+quote.feePct.toFixed(2)}%` : ''].filter(Boolean).join(' + ') || 'none'}</span>
                </>
              )}
              <span>Slippage</span>
              <span>{quote?.kind === 'jup' && quote.slippage !== undefined ? `Auto, ${+(quote.slippage * 100).toFixed(2)}%` : 'Auto'}</span>
            </>
          ) : (
            <>
              <span>Slippage</span>
              <span>
                <Dropdown value={slippage} options={SLIPPAGES.map((v) => ({ value: v, label: `${+(Number(v) * 100).toFixed(1)}%` }))} onChange={(v) => (setSlippage(v), void bg('evmswap:slippage', { value: Number(v) }).catch(() => undefined))} />
              </span>
            </>
          )}
        </div>
      )}
      {!jupiter && Number(slippage) > 0.01 && <Note level="warn">High slippage: the rate can move {+(Number(slippage) * 100).toFixed(1)}% against you</Note>}
      {lifi?.blocked && <Note level="block">{lifi.blocked}</Note>}
      {err && <Note level="block">{err}</Note>}
    </Page>
  )
}

/**
 * «You pay» and «You get»: the network, then own tokens there, the common ones, and on Solana the ones trading now;
 * search. Tokens are listed whether this wallet holds them or not.
 */
function TokenPicker({ title, nets, start, exclude, held, ui, back, onPick }: { title: string; nets: string[]; start: string; exclude?: string; held: Asset[]; ui: SwapUi; back: () => void; onPick: (t: SwapToken) => void }) {
  const { Page, Dropdown } = ui
  const [net, setNet] = useState(() => (nets.includes(start) ? start : nets[0]))
  const [q, setQ] = useState('')
  const [found, setFound] = useState<SwapHit[] | null>(null)
  const [top, setTop] = useState<SwapToken[]>([])
  const sol = net === 'solana'
  const fromKey = exclude
  useEffect(() => {
    setTop([])
    if (!sol) return
    void bg<{ majors: any[]; top: any[] }>('topTokens').then(
      (l) => setTop([...l.majors, ...l.top].map((t) => ({ chain: 'solana', id: t.id === WSOL ? 'SOL' : t.id, symbol: t.symbol, decimals: t.decimals, icon: t.icon, name: t.name }))),
      () => undefined
    )
  }, [sol])
  const mine: SwapToken[] = held.filter((a) => BigInt(a.amount) > 0n && netKey(tokenOf(a)) === net).map(tokenOf)
  const common = swapTokens(sol ? 'solana' : Number(net))
  useEffect(() => {
    setFound(null)
    const text = q.trim()
    if (!text) return
    const local = [...mine, ...common, ...top].filter((t) => matchesToken(t, text))
    const h = setTimeout(async () => {
      let more: SwapHit[] = []
      if (sol) more = (await bg<any[]>('tokens', { query: text }).catch(() => [])).slice(0, 20).map((t) => ({ chain: 'solana', id: t.id === WSOL ? 'SOL' : t.id, symbol: t.symbol, decimals: t.decimals, icon: t.icon, name: t.name }))
      // the network's own search (ticker, name, contract address) unless a coin here has exactly that ticker
      else if (isEvmAddress(text) || !local.some((t) => t.symbol.toLowerCase() === text.toLowerCase())) more = await bg<SwapHit[]>('evmswap:search', { chainId: Number(net), query: text }).catch(() => [])
      setFound(uniq([...local, ...(Array.isArray(more) ? more : [])]))
    }, 300)
    return () => clearTimeout(h)
  }, [q, net])
  // a token found by the search (not the wallet's own or a common one) shows its short address: fakes copy names
  const listedKeys = new Set([...mine, ...common].map(swapKey))
  // a token without a route or a likely fake is listed with the reason and cannot be picked
  const row = (t: SwapHit, balance?: string) => (
    <div key={swapKey(t)} className="item" onClick={t.blocked ? undefined : () => onPick(t)} style={t.blocked ? { cursor: 'default' } : undefined}>
      <span style={{ opacity: t.blocked ? 0.5 : 1, display: 'flex' }}>
        <TokenIcon symbol={t.symbol} icon={t.icon} chain={t.chain} chainId={t.chainId} size={36} />
      </span>
      <div className="grow">
        <div className="name">{t.symbol}</div>
        <div className="meta">
          {t.name || netName(t)}
          {t.chain === 'evm' && t.id !== 'native' && !listedKeys.has(swapKey(t)) ? ` · ${t.id.slice(0, 6)}…${t.id.slice(-4)}` : ''}
        </div>
        {t.blocked && <div className="meta">{t.blocked}</div>}
      </div>
      {balance && (
        <div className="val">
          <b>{balance}</b>
        </div>
      )}
    </div>
  )
  const shown = (l: SwapHit[]) => uniq(l).filter((t) => swapKey(t) !== fromKey)
  const mineKeys = new Set(mine.map(swapKey))
  return (
    <Page title={title} back={back}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <span className="dim">Network</span>
        <Dropdown value={net} options={nets.map((n) => ({ value: n, label: n === 'solana' ? 'Solana' : evmChain(Number(n))!.name, icon: n === 'solana' ? networkLogo('solana') : networkLogo('evm', Number(n)) }))} onChange={(v) => (setNet(v), setQ(''))} />
      </div>
      <input className="input" placeholder={sol ? 'Name, ticker or token address' : 'Name, ticker or 0x… address'} value={q} onChange={(e) => setQ(e.target.value)} autoFocus spellCheck={false} />
      {q.trim() ? (
        <div className="list">
          {!found && <div className="dim" style={{ padding: 8 }}>Searching…</div>}
          {found?.length === 0 && <div className="dim" style={{ padding: 8 }}>Nothing found</div>}
          {found && shown(found).map((t) => row(t))}
        </div>
      ) : (
        <>
          {shown(mine).length > 0 && (
            <>
              <div className="section">Your tokens</div>
              <div className="list">{shown(mine).map((t) => row(t, trim(held.find((a) => swapKey(tokenOf(a)) === swapKey(t))?.ui || '')))}</div>
            </>
          )}
          <div className="section">Popular</div>
          <div className="list">{shown(common).filter((t) => !mineKeys.has(swapKey(t))).map((t) => row(t))}</div>
          {sol && top.length > 0 && (
            <>
              <div className="section">Trading now</div>
              <div className="list">{shown(top).filter((t) => !mineKeys.has(swapKey(t)) && !common.some((c) => swapKey(c) === swapKey(t))).map((t) => row(t))}</div>
            </>
          )}
        </>
      )}
    </Page>
  )
}
const uniq = <T extends SwapToken>(l: T[]) => l.filter((t, i) => l.findIndex((x) => swapKey(x) === swapKey(t)) === i)
