// Wallets that do not come from the phrase, in the popup: the «Add» choice (new on the phrase / import a key /
// watch only), the «Imported» and «Watch-only» badges, and «Show key» behind the password.
import { useEffect, useState } from 'react'
import { bg, type AccountRow, type WalletState } from '../shared'
import { I } from './ui'
import { Note, Page, copyText, errText, short } from './parts'

const NET: Record<string, string> = { solana: 'Solana', evm: 'EVM', bitcoin: 'Bitcoin', tron: 'Tron', ton: 'TON', zcash: 'Zcash' }

/** «Imported» / «Watch-only» after the name; nothing for wallets on the phrase. */
export function KindBadge({ a }: { a: Pick<AccountRow, 'kind' | 'network'> }) {
  if (a.kind !== 'imported' && a.kind !== 'watch') return null
  return (
    <span className="kbadge" title={a.kind === 'watch' ? 'Watch-only: cannot sign' : 'Imported private key'}>
      {a.kind === 'watch' ? I.eye(11, 'bold') : I.key(11, 'bold')}
      {a.kind === 'watch' ? 'Watch-only' : 'Imported'}
    </span>
  )
}
/** The address line under a wallet's name. */
export const walletMeta = (a: AccountRow) => (a.kind === 'imported' || a.kind === 'watch' ? `${NET[a.network || ''] || ''}, ${short(a.address)}` : `${short(a.evm)}, ${short(a.sol)}`)
/** What the avatar shows for wallets that have no number on the phrase. */
export const avatarIcon = (kind: AccountRow['kind'] | undefined, size: number) => (kind === 'watch' ? I.eye(size * 0.5, 'bold') : I.key(size * 0.48, 'bold'))

/** Under the home actions when the active wallet is watched: why there is nothing to send. */
export function ReadOnlyLine({ s }: { s: WalletState }) {
  if (s.kind !== 'watch') return null
  // a Bitcoin or Zcash address belongs to one mode: mainnet (bc1, t1) or test (tb1, tm)
  const here = !!(s.sol || s.evm || s.btc || s.tron || s.ton || s.zec)
  return (
    <div className="roline">
      {I.eye(15)}
      <span style={{ whiteSpace: 'normal' }}>{here ? 'Watch-only: sending, swapping and connecting to sites are off' : `This is a ${s.settings.mainnet ? 'testnet' : 'mainnet'} address: its balances show when that network is on in settings`}</span>
    </div>
  )
}

type Mode = null | 'menu' | 'import' | 'watch'

/** The «Add wallet» button and the pages behind it. */
export function AddWallet({ s, reload, back }: { s: WalletState; reload: () => void; back: () => void }) {
  const [mode, setMode] = useState<Mode>(null)
  return (
    <>
      <button className="btn primary" disabled={!s.unlocked} onClick={() => setMode('menu')}>
        {I.plus(18, 'bold')} Add wallet
      </button>
      {mode === 'menu' && <AddMenu close={() => setMode(null)} pick={setMode} done={() => (reload(), back())} />}
      {mode === 'import' && <ImportKey close={() => setMode('menu')} done={() => (reload(), back())} />}
      {mode === 'watch' && <WatchAddress close={() => setMode('menu')} done={() => (reload(), back())} />}
    </>
  )
}

function AddMenu({ close, pick, done }: { close: () => void; pick: (m: Mode) => void; done: () => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const fromPhrase = () => {
    setBusy(true)
    bg('account:add', {}).then(done, (e) => (setErr(errText(e)), setBusy(false)))
  }
  const opt = (icon: React.ReactNode, t: string, d: string, on: () => void) => (
    <div className="opt link" onClick={busy ? undefined : on}>
      <span className="ticon" style={{ width: 36, height: 36 }}>
        {icon}
      </span>
      <div className="grow">
        <div className="t">{t}</div>
        <div className="dim" style={{ whiteSpace: 'normal' }}>{d}</div>
      </div>
      {I.next(16)}
    </div>
  )
  return (
    <Page title="Add" back={close} over>
      <div className="group">
        {opt(I.plus(18, 'bold'), busy ? 'Creating…' : 'New from phrase', 'The next wallet from the same recovery phrase', fromPhrase)}
        {opt(I.key(18), 'Import key', 'A Solana or EVM private key from another wallet', () => pick('import'))}
        {opt(I.eye(18), 'Watch-only', 'Any address: balances and history without a key, no signing', () => pick('watch'))}
      </div>
      {err && <Note level="block">{err}</Note>}
    </Page>
  )
}

function ImportKey({ close, done }: { close: () => void; done: () => void }) {
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  // the key leaves the page's memory as soon as it is not needed
  useEffect(() => () => setKey(''), [])
  const go = async () => {
    setBusy(true)
    setErr('')
    try {
      await bg('account:import', { key, name, password })
      setKey('')
      setPassword('')
      done()
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Page
      title="Import key"
      back={close}
      over
      footer={
        <button className="btn primary" disabled={busy || !key.trim() || !password} onClick={go}>
          {busy ? 'Encrypting…' : 'Import'}
        </button>
      }
    >
      <div className="muted" style={{ whiteSpace: 'normal' }}>Solana key: base58 from Phantom or Solflare, or an array of 64 numbers (Solana CLI file). EVM key: 64 characters, with or without 0x.</div>
      <input className="input" type="password" placeholder="Private key" value={key} onChange={(e) => setKey(e.target.value)} spellCheck={false} autoComplete="off" autoFocus />
      <input className="input" placeholder="Name (optional)" maxLength={32} value={name} onChange={(e) => setName(e.target.value)} />
      <input className="input" type="password" placeholder="Wallet password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && key && password && go()} />
      <div className="dim" style={{ whiteSpace: 'normal' }}>The key is encrypted with your password along with the phrase and stays in this browser only. The wallet gets one network: the one the key belongs to.</div>
      <Note level="warn">The recovery phrase of this wallet cannot restore this key. Save the key separately, ideally on paper.</Note>
      {err && <Note level="block">{err}</Note>}
    </Page>
  )
}

function WatchAddress({ close, done }: { close: () => void; done: () => void }) {
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    setErr('')
    try {
      await bg('account:watch', { address, name })
      done()
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Page
      title="Watch-only"
      back={close}
      over
      footer={
        <button className="btn primary" disabled={busy || !address.trim()} onClick={go}>
          {busy ? 'Checking…' : 'Add'}
        </button>
      }
    >
      <div className="muted" style={{ whiteSpace: 'normal' }}>A Solana, EVM (0x…), Bitcoin, Tron, TON or Zcash address. The wallet detects the network.</div>
      <input className="input" placeholder="Address" value={address} onChange={(e) => setAddress(e.target.value)} spellCheck={false} autoComplete="off" autoFocus />
      <input className="input" placeholder="Name (optional)" maxLength={32} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && address.trim() && go()} />
      <Note>You see balances and history. You cannot send, swap or connect this wallet to sites: it has no key.</Note>
      {err && <Note level="block">{err}</Note>}
    </Page>
  )
}

/** «Show key» in an imported wallet's menu: the password first, then the key with a copy button. */
export function ShowKeyButton({ a }: { a: AccountRow }) {
  const [open, setOpen] = useState(false)
  if (a.kind !== 'imported') return null
  return (
    <>
      <button onClick={() => setOpen(true)}>
        {I.key(15)} Show key
      </button>
      {open && <ShowKey a={a} close={() => setOpen(false)} />}
    </>
  )
}

function ShowKey({ a, close }: { a: AccountRow; close: () => void }) {
  const [password, setPassword] = useState('')
  const [key, setKey] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  // the clipboard is wiped a minute after copying, and the key leaves the page when it closes
  useEffect(() => () => setKey(null), [])
  const show = () => {
    setBusy(true)
    setErr('')
    bg<{ key: string }>('account:revealKey', { index: a.index, password })
      .then((r) => (setKey(r.key), setPassword('')), (e) => setErr(errText(e)))
      .finally(() => setBusy(false))
  }
  const copy = () =>
    copyText(key!).then(() => {
      setCopied(true)
      setTimeout(() => void navigator.clipboard.writeText('').catch(() => undefined), 60_000)
    })
  return (
    <Page title={`Key: ${a.name}`} back={close} over>
      {key ? (
        <>
          <Note level="warn">Anyone who knows this key owns the money{NET[a.network || ''] ? ` on ${NET[a.network || '']}` : ''}. Make sure no one can see or record your screen.</Note>
          <pre className="secret">{key}</pre>
          <div className="row2">
            <button className="btn" onClick={copy}>
              {copied ? <span className="ok">{I.check(16, 'bold')}</span> : I.copy(16)} {copied ? 'Copied' : 'Copy'}
            </button>
            <button className="btn" onClick={close}>Hide</button>
          </div>
          {copied && <div className="dim" style={{ whiteSpace: 'normal' }}>The clipboard clears in a minute. Do not paste the key into messengers, email or cloud notes.</div>}
        </>
      ) : (
        <>
          <div className="muted" style={{ whiteSpace: 'normal' }}>The key is stored encrypted. Enter your wallet password to show it.</div>
          <input className="input" type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && password && show()} autoFocus />
          {err && <Note level="block">{err}</Note>}
          <button className="btn primary" disabled={!password || busy} onClick={show}>
            {busy ? 'Checking…' : 'Show key'}
          </button>
        </>
      )}
    </Page>
  )
}
