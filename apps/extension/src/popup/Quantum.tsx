// The Quantum tab: the post-quantum account of the active wallet on Robinhood Chain Testnet. Setup in four steps
// (test ETH, key, funds, first operation), then send and receive with two signatures on every transfer.
import { useEffect, useState } from 'react'
import { bg } from '../shared'
import { I, Qr } from './ui'
import { Note, amt, copyText, errText, short } from './parts'
import './quantum.css'

interface QLog {
  t: number
  kind: 'publish' | 'fund' | 'create' | 'send'
  tx: string
  amount?: string
  to?: string
}
interface Overview {
  account: string
  owner: string
  regular: string
  balance: string
  regularBalance: string
  keyPublished: boolean
  deployed: boolean
  canSetup: boolean
  log: QLog[]
  explorer: string
  faucet: string
}
type StepState = 'wait' | 'run' | 'done' | 'fail'

const open = (url: string) => void chrome.tabs.create({ url })
const LOG_NAME: Record<QLog['kind'], string> = { publish: 'ML-DSA key published', fund: 'Test ETH moved in', create: 'Account created', send: 'Sent' }
const when = (t: number) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export function QuantumTab() {
  const [o, setO] = useState<Overview | null>(null)
  const [err, setErr] = useState('')
  const [steps, setSteps] = useState<StepState[]>(['wait', 'wait', 'wait'])
  const [running, setRunning] = useState(false)
  const [copied, setCopied] = useState('')
  const [view, setView] = useState<'none' | 'receive' | 'send'>('none')
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [sent, setSent] = useState<{ tx: string } | null>(null)
  const [sendErr, setSendErr] = useState('')

  const load = () =>
    bg<Overview>('quantum:state').then(
      (v) => (setO(v), setErr('')),
      (e) => setErr(errText(e))
    )
  useEffect(() => void load(), [])

  const copy = (k: string, v: string) => copyText(v).then(() => (setCopied(k), setTimeout(() => setCopied(''), 1500)))

  const setup = async () => {
    if (!o) return
    setRunning(true)
    const st: StepState[] = [o.keyPublished ? 'done' : 'wait', Number(o.balance) > 0.001 ? 'done' : 'wait', 'wait']
    setSteps([...st])
    const kinds = ['quantum:publish', 'quantum:fund', 'quantum:activate'] as const
    try {
      for (let i = 0; i < 3; i++) {
        if (st[i] === 'done') continue
        st[i] = 'run'
        setSteps([...st])
        await bg(kinds[i])
        st[i] = 'done'
        setSteps([...st])
      }
    } catch (e) {
      const i = st.indexOf('run')
      if (i >= 0) st[i] = 'fail'
      setSteps([...st])
      setErr(errText(e))
    } finally {
      setRunning(false)
      void load()
    }
  }

  const send = async () => {
    setSendErr('')
    setRunning(true)
    try {
      const r = await bg<{ tx: string }>('quantum:send', { to: to.trim(), amount: amount.trim() })
      setSent(r)
      setAmount('')
      void load()
    } catch (e) {
      setSendErr(errText(e))
    } finally {
      setRunning(false)
    }
  }

  const head = (
    <>
      <div className="qhead">
        <div className="qtitle">Quantum</div>
        <span className="qtag">Testnet</span>
      </div>
      <p className="qintro">
        A test account on Robinhood Chain that needs two signatures for every transfer: the usual ECDSA one and ML-DSA-44, the post-quantum signature NIST published as FIPS 204. A quantum computer that breaks ECDSA still cannot move the money.
      </p>
    </>
  )

  if (!o)
    return (
      <div className="qwrap">
        {head}
        {err ? <Note level="warn">{err}</Note> : <div className="dim">Loading…</div>}
      </div>
    )

  const stepIcon = (s: StepState) => (s === 'done' ? I.check(16, 'bold') : s === 'run' ? <span className="qspin" /> : s === 'fail' ? I.x(16, 'bold') : <span className="qdot" />)
  const has = Number(o.regularBalance) > 0
  const setupSteps: { name: string; sub: string; state: StepState }[] = [
    { name: 'Publish the ML-DSA key', sub: 'An ordinary transaction from your wallet address, once', state: o.keyPublished ? 'done' : steps[0] },
    { name: 'Move 0.002 test ETH in', sub: 'The account pays its own gas', state: o.deployed || Number(o.balance) > 0.001 ? 'done' : steps[1] },
    { name: 'First operation, both signatures', sub: 'Creates the account on chain', state: o.deployed ? 'done' : steps[2] },
  ]
  const max = Math.max(0, Number(o.balance) - 0.0002)

  return (
    <div className="qwrap">
      {head}
      <div className="qcard">
        <div className="qlabel">
          <span>Quantum account</span>
          <span className={`qstate${o.deployed ? ' on' : ''}`}>{o.deployed ? 'Active' : 'Not created yet'}</span>
        </div>
        <div className="qbal">
          {amt(o.balance)} <small>ETH</small>
        </div>
        <div className="qaddr">
          <span>{short(o.account)}</span>
          <button className="ib" onClick={() => copy('acc', o.account)} title="Copy address">
            {copied === 'acc' ? I.check(15, 'bold') : I.copy(15)}
          </button>
          <button className="ib" onClick={() => open(`${o.explorer}/address/${o.account}`)} title="Open in the explorer">
            {I.external(15)}
          </button>
        </div>
        {o.deployed && (
          <div className="qacts">
            <button className={`btn${view === 'receive' ? ' primary' : ''}`} onClick={() => setView(view === 'receive' ? 'none' : 'receive')}>
              {I.receive(16)} Receive
            </button>
            <button className={`btn${view === 'send' ? ' primary' : ''}`} onClick={() => (setView(view === 'send' ? 'none' : 'send'), setSent(null), setTo((t) => t || o.regular))}>
              {I.send(16)} Send
            </button>
          </div>
        )}
      </div>

      {view === 'receive' && o.deployed && (
        <div className="qpanel center">
          <Qr text={o.account} size={168} />
          <div className="qmono">{o.account}</div>
          <Note>Only test ETH on Robinhood Chain Testnet. Anything sent from another network is lost.</Note>
        </div>
      )}

      {view === 'send' && o.deployed && (
        <div className="qpanel">
          <label className="qfield">
            <span>To</span>
            <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x…" spellCheck={false} />
          </label>
          <label className="qfield">
            <span>Amount, ETH</span>
            <div className="qrow">
              <input value={amount} onChange={(e) => setAmount(e.target.value.replace(',', '.'))} placeholder="0.0001" inputMode="decimal" />
              <button className="linkbtn" onClick={() => setAmount(max > 0 ? String(+max.toFixed(6)) : '0')}>Max</button>
            </div>
          </label>
          <div className="qsign">
            {I.shield(15)} Signed by ECDSA and ML-DSA-44. The account checks both on chain.
          </div>
          <button className="btn primary" disabled={running || !to.trim() || !(Number(amount) > 0)} onClick={send}>
            {running ? <span className="qspin light" /> : I.send(16)} {running ? 'Signing and sending' : 'Send with two signatures'}
          </button>
          {sendErr && <Note level="warn">{sendErr}</Note>}
          {sent && (
            <Note level="ok">
              Sent. Both signatures were checked on chain.{' '}
              <button className="linkbtn" onClick={() => open(`${o.explorer}/tx/${sent.tx}`)}>
                See the transaction
              </button>
            </Note>
          )}
        </div>
      )}

      {!o.deployed && (
        <>
          <div className="section">Set up</div>
          <div className="qpanel">
            <div className="qstep">
              <span className={`qicon${has ? ' done' : ''}`}>{has ? I.check(16, 'bold') : <span className="qdot" />}</span>
              <div className="qtext">
                <div>Test ETH on your wallet address</div>
                <div className="qsub">
                  {short(o.regular)} holds {amt(o.regularBalance)} ETH
                </div>
                <div className="qlinks">
                  <button className="linkbtn" onClick={() => copy('reg', o.regular)}>
                    {copied === 'reg' ? 'Copied' : 'Copy address'}
                  </button>
                  <button className="linkbtn" onClick={() => open(o.faucet)}>
                    Faucet {I.external(12)}
                  </button>
                </div>
              </div>
            </div>
            {setupSteps.map((s) => (
              <div className="qstep" key={s.name}>
                <span className={`qicon ${s.state}`}>{stepIcon(s.state)}</span>
                <div className="qtext">
                  <div>{s.name}</div>
                  <div className="qsub">{s.sub}</div>
                </div>
              </div>
            ))}
            <button className="btn primary" disabled={running || !o.canSetup} onClick={setup}>
              {running ? <span className="qspin light" /> : I.shield(16)} {running ? 'Setting up' : 'Set up the account'}
            </button>
            {!o.canSetup && !running && <Note>Get test ETH from the faucet to your wallet address, then come back. About 0.003 ETH is enough.</Note>}
            {err && <Note level="warn">{err}</Note>}
          </div>
        </>
      )}

      <div className="section">How it works</div>
      <ol className="qhow">
        <li>
          <b>Two keys from your phrase.</b> An ECDSA key and an ML-DSA-44 key, both made from the same recovery words. Nothing new to write down.
        </li>
        <li>
          <b>An account that checks both.</b> The money sits on a smart contract account (ERC-4337). It runs a transfer only if both signatures are valid.
        </li>
        <li>
          <b>The key is published once.</b> The ML-DSA public key is large, so it goes on chain in one transaction and the account points at it.
        </li>
        <li>
          <b>Why a testnet.</b> The contracts are not audited yet. Until they are, the account lives on the test network, with ETH that has no value.
        </li>
      </ol>

      {o.log.length > 0 && (
        <>
          <div className="section">Activity</div>
          <div className="qpanel qlog">
            {o.log.map((l) => (
              <button key={l.tx} className="qlogrow" onClick={() => open(`${o.explorer}/tx/${l.tx}`)}>
                <span>{LOG_NAME[l.kind]}</span>
                <span className="qsub">{l.amount ? `${l.amount} ETH · ` : ''}{when(l.t)}</span>
                {I.external(13)}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
