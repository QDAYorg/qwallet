// Native SOL staking in the popup: stake accounts of the active wallet with validator, amount and state; staking with
// a validator from the list (a solid low-commission one by default); unstake and withdraw. Every operation is an
// ordinary preview (simulation + confirmation) passed to the caller's Confirm screen.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { bg, type Preview, type WalletState } from '../shared'
import { I, TokenIcon } from './ui'
import { Note, Page, amt, errText, short } from './parts'
import { ownerOf, useCached } from './cache'
import type { StakeRow, ValidatorRow } from '../stake-bg'

type ConfirmFn = (p: Preview, back: () => void, done: () => void) => ReactNode
interface Overview {
  accounts: StakeRow[]
  partial: boolean
  epoch: number
  rentSol: string
  minimumSol: string
  balanceSol?: string
}
const STATE: Record<StakeRow['state'], string> = { activating: 'Activating', active: 'Active', deactivating: 'Deactivating', inactive: 'Not staked' }
const pctText = (x?: number) => (x === undefined ? '' : `≈ ${(x * 100).toFixed(1)}%`)
const vName = (v: ValidatorRow | undefined, vote?: string) => v?.name || (vote ? short(vote) : 'No validator')

function VLogo({ v, vote }: { v?: ValidatorRow; vote?: string }) {
  const [bad, setBad] = useState(false)
  return <span className="vlogo">{v?.image && !bad ? <img src={v.image} alt="" referrerPolicy="no-referrer" onError={() => setBad(true)} /> : (v?.name || vote || '?').slice(0, 1).toUpperCase()}</span>
}

/** Validators: the fast list from the node first, then names and yields from Stakewiz when they arrive. */
function useValidators(on: boolean) {
  const [v, setV] = useState<{ list: ValidatorRow[]; pick?: string } | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    if (!on) return
    let live = true
    bg<{ list: ValidatorRow[]; pick?: string; infoPending: boolean }>('stake:validators').then(
      (r) => {
        if (!live) return
        setV(r)
        if (r.infoPending) bg<{ list: ValidatorRow[]; pick?: string }>('stake:validators', { wait: true }).then((x) => live && setV(x), () => undefined)
      },
      (e) => live && setErr(errText(e))
    )
    return () => void (live = false)
  }, [on])
  return { v, err }
}

export function Staking({ s, back, confirm }: { s: WalletState; back: () => void; confirm: ConfirmFn }) {
  // the stake accounts from last time at once; the buttons and the form wait for the background's answer
  const ov = useCached<Overview>('stake:sol', ownerOf(s, [s.sol]), () => bg<Overview>('stake:list'))
  const o = ov.v
  const [actErr, setErr] = useState('')
  const err = actErr || ov.error
  const [open, setOpen] = useState<string | null>(null)
  const [view, setView] = useState<'list' | 'stake'>('list')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState('')
  const ro = s.kind === 'watch'
  const vals = useValidators(true)
  const load = () => (setErr(''), ov.reload())
  const byVote = useMemo(() => new Map((vals.v?.list || []).map((x) => [x.vote, x])), [vals.v])
  if (preview) return <>{confirm(preview, () => setPreview(null), () => (setPreview(null), setView('list'), load()))}</>
  if (view === 'stake') return <StakeForm s={s} o={ov.fresh ? o : null} vals={vals.v} err={vals.err} back={() => setView('list')} onPreview={setPreview} />
  const act = (type: string, row: StakeRow) => {
    setBusy(row.address + type)
    setErr('')
    bg<Preview>(type, { stake: row.address, name: row.voter ? byVote.get(row.voter)?.name : undefined })
      .then(setPreview, (e) => setErr(errText(e)))
      .finally(() => setBusy(''))
  }
  const staked = (o?.accounts || []).filter((a) => a.state === 'active' || a.state === 'activating').reduce((n, a) => n + Number(a.sol), 0)
  return (
    <Page
      title="SOL staking"
      back={back}
      footer={
        ro ? undefined : (
          <button className="btn primary" disabled={!ov.fresh} onClick={() => setView('stake')}>
            {I.plus(18, 'bold')} Stake SOL
          </button>
        )
      }
    >
      <div className="stakesum">
        <TokenIcon symbol="SOL" chain="solana" size={34} badge={false} />
        <div className="grow">
          <div className="dim">Staked{o && ov.updating ? ', refreshing…' : ''}</div>
          <div className="big">{o ? `${amt(String(staked))} SOL` : '…'}</div>
        </div>
      </div>
      {ro && <Note>Watch-only wallet: you can see the stake, but you cannot stake, unstake or withdraw SOL from here.</Note>}
      {err && <Note level="block">{err}</Note>}
      {o?.partial && <Note>This node does not allow searching all stake accounts. Showing accounts created by this wallet, Solflare and Solana CLI. Add your own Solana RPC in settings to see all of them.</Note>}
      {o && !o.accounts.length && <div className="empty">No stake yet. Staked SOL earns rewards every epoch (about 2 days), and you can unstake at any time.</div>}
      {!o && !err && <div className="dim">Looking for stake accounts…</div>}
      <div className="list">
        {(o?.accounts || []).map((a) => {
          const v = a.voter ? byVote.get(a.voter) : undefined
          const canDeactivate = !ro && !a.foreignStaker && (a.state === 'active' || a.state === 'activating')
          const canWithdraw = !ro && a.state === 'inactive' && !a.locked
          return (
            <div key={a.address}>
              <div className="item" onClick={() => setOpen(open === a.address ? null : a.address)}>
                <VLogo v={v} vote={a.voter} />
                <div className="grow">
                  <div className="name">{vName(v, a.voter)}</div>
                  <div className="meta">
                    <span className={`state ${a.state}`}>{STATE[a.state]}</span>
                    {v ? `, commission ${v.commission}%` : ''}
                    {v?.apy !== undefined && a.state !== 'inactive' ? `, ${pctText(v.apy)}` : ''}
                  </div>
                </div>
                <div className="val">
                  <b>{amt(a.sol)} SOL</b>
                </div>
              </div>
              {open === a.address && (
                <div className="stakeacts accmenu">
                  {canDeactivate && (
                    <button disabled={!!busy || !ov.fresh} onClick={() => act('stake:prepareDeactivate', a)}>
                      {I.x(14)} {busy === a.address + 'stake:prepareDeactivate' ? 'Checking…' : 'Unstake'}
                    </button>
                  )}
                  {canWithdraw && (
                    <button disabled={!!busy || !ov.fresh} onClick={() => act('stake:prepareWithdraw', a)}>
                      {I.receive(14)} {busy === a.address + 'stake:prepareWithdraw' ? 'Checking…' : 'Withdraw to wallet'}
                    </button>
                  )}
                  <button onClick={() => window.open(`https://explorer.solana.com/address/${a.address}${s.settings.mainnet ? '' : s.settings.localnet ? '?cluster=custom' : '?cluster=devnet'}`, '_blank')}>
                    {I.external(14)} Explorer
                  </button>
                  {a.state === 'deactivating' && <div className="dim" style={{ whiteSpace: 'normal', width: '100%' }}>You can withdraw after epoch {o?.epoch} ends.</div>}
                  {a.foreignStaker && <div className="dim" style={{ whiteSpace: 'normal', width: '100%' }}>Another address controls this stake account: you cannot unstake it from here.</div>}
                  {a.locked && <div className="dim" style={{ whiteSpace: 'normal', width: '100%' }}>This account is locked (lockup): you cannot withdraw SOL yet.</div>}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </Page>
  )
}

function StakeForm({ s, o, vals, err: listErr, back, onPreview }: { s: WalletState; o: Overview | null; vals: { list: ValidatorRow[]; pick?: string } | null; err: string; back: () => void; onPreview: (p: Preview) => void }) {
  const [amount, setAmount] = useState('')
  const [vote, setVote] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const chosen = vals?.list.find((x) => x.vote === (vote ?? vals.pick))
  // everything minus the stake account's reserve and a little for fees
  const max = o?.balanceSol !== undefined ? Math.max(0, Number(o.balanceSol) - Number(o.rentSol) - 0.002) : undefined
  const tooSmall = !!amount && o && Number(amount) < Number(o.minimumSol)
  if (picking) return <ValidatorList vals={vals} current={chosen?.vote} back={() => setPicking(false)} pick={(v) => (setVote(v), setPicking(false))} />
  const go = async () => {
    if (!chosen) return
    setBusy(true)
    setErr('')
    try {
      onPreview(await bg<Preview>('stake:prepare', { vote: chosen.vote, amount, name: chosen.name }))
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Page
      title="Stake SOL"
      back={back}
      footer={
        <button className="btn primary" disabled={busy || !amount || !chosen || !!tooSmall} onClick={go}>
          {busy ? 'Checking…' : !amount ? 'Enter an amount' : tooSmall ? `Minimum ${o!.minimumSol} SOL` : 'Continue'}
        </button>
      }
    >
      <div className="abox">
        <div className="abox-lbl">Amount</div>
        <div className="abox-row">
          <input inputMode="decimal" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value.replace(',', '.'))} aria-label="Amount" autoFocus />
          <button className="tokbtn" disabled>
            <TokenIcon symbol="SOL" chain="solana" size={28} /> SOL
          </button>
        </div>
        <div className="abox-foot">
          <span>{o ? `Minimum ${o.minimumSol} SOL` : ''}</span>
          <span className="abox-bal">
            {o?.balanceSol !== undefined && `${amt(o.balanceSol)} SOL`}
            {max !== undefined && max > 0 && (
              <button className="linkbtn" onClick={() => setAmount(String(Math.floor(max * 1e6) / 1e6))}>
                Max
              </button>
            )}
          </span>
        </div>
      </div>
      <div className="section" style={{ margin: 0 }}>Validator</div>
      {chosen ? (
        <button className="vpick" onClick={() => setPicking(true)}>
          <VLogo v={chosen} vote={chosen.vote} />
          <div className="grow">
            <div className="name">{vName(chosen, chosen.vote)}</div>
            <div className="meta">
              Commission {chosen.commission}%{chosen.apy !== undefined ? `, ${pctText(chosen.apy)} APY` : ''}
              {chosen.vote === vals?.pick ? ', picked for quality' : ''}
            </div>
          </div>
          <span className="dim" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            Change {I.next(12, 'bold')}
          </span>
        </button>
      ) : (
        <div className="dim">{listErr || 'Loading validators…'}</div>
      )}
      {chosen && vals && vals.list.length > 1 && <div className="dim">{vals.list.length.toLocaleString('en-US')} {vals.list.length === 1 ? 'validator' : 'validators'} to choose from: tap to pick another.</div>}
      {o && <div className="dim" style={{ whiteSpace: 'normal' }}>The stake account also holds a {o.rentSol} SOL reserve: you get it back when you withdraw the stake. Rewards start from the next epoch.</div>}
      {!s.settings.mainnet && <Note>Testnet: rewards and SOL are not real.</Note>}
      {err && <Note level="block">{err}</Note>}
    </Page>
  )
}

function ValidatorList({ vals, current, back, pick }: { vals: { list: ValidatorRow[]; pick?: string } | null; current?: string; back: () => void; pick: (vote: string) => void }) {
  const [q, setQ] = useState('')
  const list = useMemo(() => {
    const all = vals?.list || []
    const t = q.trim().toLowerCase()
    const found = t ? all.filter((v) => v.vote.toLowerCase().startsWith(t) || (v.name || '').toLowerCase().includes(t)) : all.filter((v) => !v.superminority && v.commission <= 10)
    return found.slice(0, 80)
  }, [vals, q])
  return (
    <Page title="Validator" back={back}>
      <input className="input" placeholder="Name or address" value={q} onChange={(e) => setQ(e.target.value)} spellCheck={false} autoFocus />
      {!q && <div className="dim" style={{ whiteSpace: 'normal' }}>Leaves out the largest validators (a third of all stake) and those with commission over 10%. Search finds all of them.</div>}
      <div className="list">
        {list.map((v) => (
          <div className="item" key={v.vote} onClick={() => pick(v.vote)}>
            <VLogo v={v} vote={v.vote} />
            <div className="grow">
              <div className="name">
                {vName(v, v.vote)}
                {v.vote === vals?.pick && <span className="kbadge">best pick</span>}
              </div>
              <div className="meta">
                Commission {v.commission}%{v.apy !== undefined ? `, ${pctText(v.apy)}` : ''}, {v.stakeSol.toLocaleString('en-US')} SOL{v.superminority ? ', large' : ''}
              </div>
            </div>
            {v.vote === current && <span className="ok">{I.check(16, 'bold')}</span>}
          </div>
        ))}
        {vals && !list.length && <div className="empty">Nothing found.</div>}
      </div>
    </Page>
  )
}

/** The staking line in the DeFi tab: what is staked now, and the way into the staking screen. */
export function StakeEntry({ s, open }: { s: WalletState; open: () => void }) {
  // the same stored overview as the screen: it opens with what this line loaded
  const ov = useCached<Overview>('stake:sol', ownerOf(s, [s.sol]), () => bg<Overview>('stake:list'))
  const sum = ov.v ? { sol: ov.v.accounts.filter((a) => a.state !== 'inactive').reduce((n, a) => n + Number(a.sol), 0), n: ov.v.accounts.length } : null
  if (!s.sol) return null
  return (
    <div className="group">
      <div className="opt link" onClick={open}>
        <TokenIcon symbol="SOL" chain="solana" size={34} badge={false} />
        <div className="grow">
          <div className="t">SOL staking</div>
          <div className="dim">{sum && sum.n ? `Staked ${amt(String(sum.sol))} SOL, accounts: ${sum.n}` : 'Native staking with a validator'}</div>
        </div>
        {I.next(16)}
      </div>
    </div>
  )
}
