// Staking in Ethereum (Lido), BNB Chain, Tron and TON, one screen for all four in the look of the SOL one: the total,
// the positions with their actions, and the form behind the footer button. What a network shows and which operations
// it has comes from the core (stake/view.ts) through the background; every operation is the usual preview, passed to
// the caller's Confirm screen. Two-step operations (an approval before a withdrawal, votes after a freeze) wait for
// the first transaction to land and then open the second preview.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { NetStake, StakeActionView, StakeFormView, StakeIcon, StakePositionView, StakeRequest, StakeView, ValidatorView } from '@qwallet/core/stake/view'
import { STAKE_NET_INFO, stakeNetsOf } from '@qwallet/core/stake/view'
import { bg, type Preview, type WalletState } from '../shared'
import { I, TokenIcon } from './ui'
import { Note, Page, amt, errText } from './parts'
import { ownerOf, useCached, vc } from './cache'

type ConfirmFn = (p: Preview, back: () => void, done: () => void) => ReactNode
type Prepared = { preview: Preview; next?: StakeRequest }
const ICON: Record<StakeIcon, (s?: number) => ReactNode> = { x: (n) => I.x(n), receive: (n) => I.receive(n), plus: (n) => I.plus(n), check: (n) => I.check(n), refresh: (n) => I.refresh(n), swap: (n) => I.swap(n) }
const chainOf = (net: NetStake) => STAKE_NET_INFO[net].family
/** the wallet's address in a network: whose stored screen it is */
const addrOf = (s: WalletState, net: NetStake) => ({ evm: s.evm, tron: s.tron, ton: s.ton, solana: s.sol })[chainOf(net)]
const pctText = (x?: number) => (x === undefined ? '' : `≈ ${(x * 100).toFixed(1)}%`)

/** A validator's or protocol's logo; its first letter while there is none or it does not load. */
function Letter({ text, image }: { text: string; image?: string }) {
  const [bad, setBad] = useState(false)
  useEffect(() => setBad(false), [image])
  return <span className="vlogo">{image && !bad ? <img src={image} alt="" referrerPolicy="no-referrer" onError={() => setBad(true)} /> : text.slice(0, 1).toUpperCase()}</span>
}

/** Runs one operation: preview, confirm, and the next step when the first one asks for it. */
function useFlow(confirm: ConfirmFn, reload: () => void) {
  const [cur, setCur] = useState<Prepared | null>(null)
  const [waiting, setWaiting] = useState('')
  const [err, setErr] = useState('')
  const start = async (req: StakeRequest) => {
    setErr('')
    setCur(await bg<Prepared>('stakenet:prepare', { req }))
  }
  const done = async () => {
    const was = cur
    setCur(null)
    reload()
    if (!was?.next) return
    setWaiting('Waiting for the network to confirm the first step…')
    try {
      const st = await bg<string>('stakenet:wait', { id: was.preview.id })
      if (st === 'failed') throw new Error('The first step failed on the network: the second did not start')
      setWaiting('Preparing the second step…')
      await start(was.next)
    } catch (e) {
      setErr(errText(e))
    } finally {
      setWaiting('')
      reload()
    }
  }
  const node = cur ? confirm(cur.preview, () => setCur(null), () => void done()) : null
  return { node, start, waiting, err, setErr }
}

export function StakeNetScreen({ s, net, back, confirm }: { s: WalletState; net: NetStake; back: () => void; confirm: ConfirmFn }) {
  // the screen from last time at once; its forms and buttons wait for the background's view (amounts, max)
  const c = useCached<StakeView>(`stake:${net}`, ownerOf(s, [addrOf(s, net)]), () => bg<StakeView>('stakenet:view', { net }))
  const v = c.v
  const err = c.error
  const [open, setOpen] = useState<string | null>(null)
  const [form, setForm] = useState<StakeFormView | null>(null)
  const [ask, setAsk] = useState<{ a: StakeActionView; p: StakePositionView } | null>(null)
  const [busy, setBusy] = useState('')
  const ro = !stakeNetsOf(s).find((x) => x.net === net)?.canSign
  const flow = useFlow(confirm, c.reload)
  if (flow.node) return <>{flow.node}</>
  const run = async (key: string, req: StakeRequest) => {
    setBusy(key)
    flow.setErr('')
    try {
      await flow.start(req)
      setForm(null)
      setAsk(null)
    } catch (e) {
      flow.setErr(errText(e))
    } finally {
      setBusy('')
    }
  }
  if (form) return <StakeForm s={s} net={net} f={form} busy={!!busy} err={flow.err} back={() => (setForm(null), flow.setErr(''))} go={(args) => run('form', { net, op: form.op, args })} />
  if (ask)
    return (
      <AmountPage
        a={ask.a}
        busy={!!busy}
        err={flow.err}
        back={() => (setAsk(null), flow.setErr(''))}
        go={(amount) => run('ask', { net, op: ask.a.op, args: { ...ask.a.args, amount } })}
      />
    )
  const symbol = v?.symbol || STAKE_NET_INFO[net].symbol(s.settings.mainnet)
  const act = (p: StakePositionView, a: StakeActionView) => (a.amount ? setAsk({ a, p }) : void run(p.id + a.op, { net, op: a.op, args: a.args }))
  return (
    <Page
      title={v?.title || STAKE_NET_INFO[net].title}
      back={back}
      footer={
        ro || !v || v.mainnetOnly || !v.forms.length ? undefined : (
          <div className={v.forms.length > 1 ? 'row2' : undefined} style={v.forms.length > 1 ? undefined : { display: 'grid' }}>
            {v.forms.map((f, i) => (
              <button key={f.op} className={`btn${i === 0 ? ' primary' : ''}`} disabled={!c.fresh} onClick={() => setForm(f)}>
                {i === 0 && I.plus(18, 'bold')} {f.title}
              </button>
            ))}
          </div>
        )
      }
    >
      <div className="stakesum">
        <TokenIcon symbol={symbol} chain={chainOf(net)} chainId={net === 'eth' ? 1 : net === 'bnb' ? (s.settings.mainnet ? 56 : 97) : undefined} size={34} badge={false} />
        <div className="grow">
          <div className="dim">Staked{v && c.updating ? ', refreshing…' : ''}</div>
          <div className="big">{v ? `${amt(v.staked)} ${symbol}` : '…'}</div>
          {v?.sub && <div className="dim" style={{ whiteSpace: 'normal' }}>{v.sub}</div>}
        </div>
      </div>
      {ro && <Note>{s.kind === 'watch' ? 'Watch-only wallet: you can see the stake, but you cannot stake or withdraw from here.' : 'The key of this wallet signs on another network: you can see the stake, but you cannot manage it from here.'}</Note>}
      {err && <Note level="block">{err}</Note>}
      {flow.err && <Note level="block">{flow.err}</Note>}
      {flow.waiting && <Note>{flow.waiting}</Note>}
      {v?.notes.map((n, i) => (
        <Note key={i} level={n.level}>
          {n.message}
        </Note>
      ))}
      {v && !v.mainnetOnly && !v.positions.length && <div className="empty">{v.empty}</div>}
      {!v && !err && <div className="dim">Loading…</div>}
      <div className="list">
        {(v?.positions || []).map((p) => (
          <div key={p.id}>
            <div className="item" onClick={() => setOpen(open === p.id ? null : p.id)}>
              <Letter text={p.title} image={p.image} />
              <div className="grow">
                <div className="name">{p.title}</div>
                <div className="meta">
                  {p.state && <span className={`state ${p.state.tone === 'pos' ? 'active' : p.state.tone === 'warn' ? 'activating' : 'inactive'}`}>{p.state.text}</span>}
                  {p.state && p.meta ? ', ' : ''}
                  {p.meta}
                </div>
              </div>
              <div className="val">
                <b>{p.value}</b>
              </div>
            </div>
            {open === p.id && (
              <div className="stakeacts accmenu">
                {!ro &&
                  p.actions.map((a) => (
                    <button key={a.op} disabled={!!busy || !c.fresh} onClick={() => act(p, a)}>
                      {ICON[a.icon](14)} {busy === p.id + a.op ? 'Checking…' : a.label}
                    </button>
                  ))}
                {p.link && (
                  <button onClick={() => window.open(p.link, '_blank')}>
                    {I.external(14)} Explorer
                  </button>
                )}
                {p.hints.map((h, i) => (
                  <div key={i} className="dim" style={{ whiteSpace: 'normal', width: '100%' }}>
                    {h}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      {v?.explorer && (
        <button className="linkbtn" style={{ justifySelf: 'start' }} onClick={() => window.open(v.explorer, '_blank')}>
          {I.external(13)} Wallet in explorer
        </button>
      )}
    </Page>
  )
}

/** Amount for an action under a position (withdraw part of a stake). */
function AmountPage({ a, busy, err, back, go }: { a: StakeActionView; busy: boolean; err: string; back: () => void; go: (amount: string) => void }) {
  const q = a.amount!
  const [amount, setAmount] = useState('')
  const over = !!amount && Number(amount) > Number(q.max)
  const under = !!amount && q.min !== undefined && Number(amount) < Number(q.min)
  return (
    <Page
      title={q.title}
      back={back}
      footer={
        <button className="btn primary" disabled={busy || !amount || !(Number(amount) > 0) || over || under} onClick={() => go(amount)}>
          {busy ? 'Checking…' : !amount ? 'Enter an amount' : over ? 'More than you have' : under ? `Minimum ${q.min} ${q.symbol}` : q.button}
        </button>
      }
    >
      <AmountBox symbol={q.symbol} amount={amount} setAmount={setAmount} max={q.max} left={q.min ? `Minimum ${q.min} ${q.symbol}` : ''} />
      {q.hints.map((h, i) => (
        <div key={i} className="dim" style={{ whiteSpace: 'normal' }}>
          {h}
        </div>
      ))}
      {err && <Note level="block">{err}</Note>}
    </Page>
  )
}

function AmountBox({ symbol, amount, setAmount, max, left }: { symbol: string; amount: string; setAmount: (v: string) => void; max?: string; left: string }) {
  return (
    <div className="abox">
      <div className="abox-lbl">Amount</div>
      <div className="abox-row">
        <input inputMode="decimal" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value.replace(',', '.').replace(/[^\d.]/g, ''))} aria-label="Amount" autoFocus />
        <button className="tokbtn" disabled>
          {symbol}
        </button>
      </div>
      <div className="abox-foot">
        <span>{left}</span>
        <span className="abox-bal">
          {max !== undefined && `${amt(max)} ${symbol}`}
          {max !== undefined && Number(max) > 0 && (
            <button className="linkbtn" onClick={() => setAmount(max)}>
              Max
            </button>
          )}
        </span>
      </div>
    </div>
  )
}

function StakeForm({ s, net, f, busy, err, back, go }: { s: WalletState; net: NetStake; f: StakeFormView; busy: boolean; err: string; back: () => void; go: (args: Record<string, string>) => void }) {
  const [amount, setAmount] = useState('')
  const [choice, setChoice] = useState(f.choice?.value || '')
  const [vid, setVid] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const vals = useValidators(net, !!f.validators)
  const chosen = vals.list?.find((x) => x.id === (vid ?? vals.list?.find((y) => y.pick)?.id ?? vals.list?.[0]?.id))
  if (picking && vals.list) return <ValidatorList title={f.validatorLabel || 'Validator'} list={vals.list} current={chosen?.id} back={() => setPicking(false)} pick={(id) => (setVid(id), setPicking(false))} />
  const over = !f.noAmount && !!amount && f.max !== undefined && Number(amount) > Number(f.max)
  const under = !f.noAmount && !!amount && f.min !== undefined && Number(amount) < Number(f.min)
  const ready = (f.noAmount || (!!amount && Number(amount) > 0 && !over && !under)) && (!f.validators || !!chosen)
  const args: Record<string, string> = { ...(f.noAmount ? {} : { amount }), ...(f.choice ? { [f.choice.key]: choice } : {}), ...(f.validators && chosen ? { validator: chosen.id, validatorName: chosen.name } : {}) }
  const hint = f.choice?.options.find((o) => o.value === choice)?.hint
  return (
    <Page
      title={f.title}
      back={back}
      footer={
        <button className="btn primary" disabled={busy || !ready} onClick={() => go(args)}>
          {busy ? 'Checking…' : !f.noAmount && !amount ? 'Enter an amount' : over ? 'More than you have' : under ? `Minimum ${f.min} ${f.symbol}` : f.button}
        </button>
      }
    >
      {!f.noAmount && <AmountBox symbol={f.symbol} amount={amount} setAmount={setAmount} max={f.max} left={f.min ? `Minimum ${f.min} ${f.symbol}` : f.balance !== undefined ? `In wallet ${amt(f.balance)}` : ''} />}
      {f.choice && (
        <>
          <div className="section" style={{ margin: 0 }}>{f.choice.label}</div>
          <div className="seg" style={{ justifyContent: 'flex-start' }}>
            {f.choice.options.map((o) => (
              <button key={o.value} className={choice === o.value ? 'on' : ''} onClick={() => setChoice(o.value)}>
                {o.label}
              </button>
            ))}
          </div>
          {hint && <div className="dim" style={{ whiteSpace: 'normal' }}>{hint}</div>}
        </>
      )}
      {f.validators && (
        <>
          <div className="section" style={{ margin: 0 }}>{f.validatorLabel || 'Validator'}</div>
          {chosen ? (
            <button className="vpick" onClick={() => setPicking(true)}>
              <Letter text={chosen.name} image={chosen.image} />
              <div className="grow">
                <div className="name">{chosen.name}</div>
                <div className="meta">
                  {[chosen.commission !== undefined ? `Commission ${chosen.commission}%` : '', chosen.apr !== undefined ? `${pctText(chosen.apr)} APR` : '', chosen.pick ? 'picked for quality' : ''].filter(Boolean).join(', ')}
                </div>
              </div>
              <span className="dim" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                Change {I.next(12, 'bold')}
              </span>
            </button>
          ) : (
            <div className="dim">{vals.err || 'Loading validators…'}</div>
          )}
        </>
      )}
      {f.hints.map((h, i) => (
        <div key={i} className="dim" style={{ whiteSpace: 'normal' }}>
          {h}
        </div>
      ))}
      {!s.settings.mainnet && <Note>Testnet: rewards and coins are not real.</Note>}
      {err && <Note level="block">{err}</Note>}
    </Page>
  )
}

function useValidators(net: NetStake, on: boolean) {
  const [list, setList] = useState<ValidatorView[] | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    if (!on) return
    let live = true
    bg<ValidatorView[]>('stakenet:validators', { net }).then((r) => live && setList(r), (e) => live && setErr(errText(e)))
    return () => void (live = false)
  }, [net, on])
  return { list, err }
}

function ValidatorList({ title, list, current, back, pick }: { title: string; list: ValidatorView[]; current?: string; back: () => void; pick: (id: string) => void }) {
  const [q, setQ] = useState('')
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    return (t ? list.filter((v) => v.id.toLowerCase().startsWith(t) || v.name.toLowerCase().includes(t)) : list).slice(0, 80)
  }, [list, q])
  return (
    <Page title={title} back={back}>
      <input className="input" placeholder="Name or address" value={q} onChange={(e) => setQ(e.target.value)} spellCheck={false} autoFocus />
      <div className="list">
        {shown.map((v) => (
          <div className="item" key={v.id} onClick={() => pick(v.id)}>
            <Letter text={v.name} image={v.image} />
            <div className="grow">
              <div className="name">
                {v.name}
                {v.pick && <span className="kbadge">best pick</span>}
              </div>
              <div className="meta">{[v.commission !== undefined ? `Commission ${v.commission}%` : '', v.apr !== undefined ? pctText(v.apr) : '', v.stake || '', v.meta || ''].filter(Boolean).join(', ')}</div>
            </div>
            {v.id === current && <span className="ok">{I.check(16, 'bold')}</span>}
          </div>
        ))}
        {!shown.length && <div className="empty">Nothing found.</div>}
      </div>
    </Page>
  )
}

/** The other networks under «Staking» on the DeFi tab: each line opens its screen. SOL keeps its own line. */
export function StakeNetEntries({ s, open }: { s: WalletState; open: (net: NetStake) => void }) {
  const nets = stakeNetsOf(s).filter((x) => x.net !== 'sol') as { net: NetStake; canSign: boolean }[]
  const [sum, setSum] = useState<Record<string, { staked: string; sub?: string; mainnetOnly?: boolean }>>({})
  const key = nets.map((n) => n.net).join(',')
  useEffect(() => {
    let live = true
    setSum({})
    const sumOf = (v: StakeView) => ({ staked: v.staked, sub: v.sub, mainnetOnly: v.mainnetOnly })
    // each line from the stored screen at once, then from the background; the screen opens with what was read here
    for (const { net } of nets) {
      const owner = ownerOf(s, [addrOf(s, net)])
      let got = false
      if (owner) void vc.read<StakeView>(`stake:${net}`, owner, 0).then((c) => live && !got && c && setSum((x) => ({ ...x, [net]: sumOf(c.v) })), () => undefined)
      bg<StakeView>('stakenet:view', { net }).then(
        (v) => {
          if (owner) void vc.write(`stake:${net}`, owner, v)
          if (!live) return
          got = true
          setSum((x) => ({ ...x, [net]: sumOf(v) }))
        },
        () => undefined
      )
    }
    return () => void (live = false)
  }, [s.account, s.settings.mainnet, s.settings.localnet, key])
  if (!nets.length) return null
  return (
    <div className="group">
      {nets.map(({ net }) => {
        const info = STAKE_NET_INFO[net]
        const symbol = info.symbol(s.settings.mainnet)
        const r = sum[net]
        return (
          <div key={net} className="opt link" onClick={() => open(net)}>
            <TokenIcon symbol={symbol} chain={info.family} chainId={net === 'eth' ? 1 : net === 'bnb' ? (s.settings.mainnet ? 56 : 97) : undefined} size={34} badge={false} />
            <div className="grow">
              <div className="t">{info.title}</div>
              <div className="dim">{r?.mainnetOnly ? 'Mainnet only' : r && Number(r.staked) > 0 ? `Staked ${amt(r.staked)} ${symbol}${r.sub ? `, ${r.sub}` : ''}` : r?.sub || info.how}</div>
            </div>
            {I.next(16)}
          </div>
        )
      })}
    </div>
  )
}
