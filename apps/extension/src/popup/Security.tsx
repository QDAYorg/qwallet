// Popup screens for the security and token features: the resolved name under the recipient field, the hidden
// (spam) tokens switch, tokens added by address and Settings → «Approvals». Kept apart from App.tsx, which only
// hooks them in.
import { useEffect, useState, type ReactNode } from 'react'
import { chainsFor, evmChain, setUserChains } from '@qwallet/core/evm/chains'
import { bg, short, type Asset, type Preview, type WalletState } from '../shared'
import { Dropdown, I, networkLogo, TokenIcon } from './ui'

const errText = (e: unknown) => String((e as Error)?.message || e)
/** A name the background can resolve: .eth, .sol, .ton (it says which network it is for). */
export const looksLikeName = (s: string) => /^[^\s/:]+\.(eth|sol|ton)$/i.test(s.trim()) && !/^0x[0-9a-f]{40}$/i.test(s.trim())

export interface NameState {
  busy: boolean
  address?: string
  name?: string
  via?: string
  error?: string
}
/** Resolves a .eth / .sol / .ton name typed into the recipient field (after a short pause). */
export function useRecipientName(chain: string | undefined, input: string): NameState {
  const [st, setSt] = useState<NameState>({ busy: false })
  useEffect(() => {
    const v = input.trim()
    if (!chain || !looksLikeName(v)) return setSt({ busy: false })
    setSt({ busy: true })
    let live = true
    const t = setTimeout(
      () =>
        bg<{ name: string; address: string; via: string }>('resolveName', { input: v, chain }).then(
          (r) => live && setSt({ busy: false, address: r.address, name: r.name, via: r.via }),
          (e) => live && setSt({ busy: false, error: errText(e) })
        ),
      350
    )
    return () => ((live = false), clearTimeout(t))
  }, [chain, input])
  return st
}
/** Under the field: the address the name points to (checked like any address), or why it did not resolve. */
export function NameLine({ r }: { r: NameState }) {
  if (r.busy) return <div className="note">{I.refresh(16)}<div>Looking up the name…</div></div>
  if (r.error)
    return (
      <div className="note block">
        {I.alert(16)}
        <div>{r.error}</div>
      </div>
    )
  if (!r.address) return null
  return (
    <div className="note">
      {I.check(16)}
      <div>
        {r.name}: <span style={{ color: 'var(--text)', wordBreak: 'break-all' }}>{r.address}</span>
        <span className="dim"> · {r.via}</span>
      </div>
    </div>
  )
}

/** The «Hidden tokens» switch at the end of the coin list. */
export function HiddenTokensRow({ count, on, toggle }: { count: number; on: boolean; toggle: () => void }) {
  if (!count) return null
  return (
    <div className="fold" onClick={toggle} role="button">
      <span className="ticon">{I.eyeOff(16)}</span>
      <span className="grow" style={{ flex: 1 }}>
        Hidden tokens: {count}
        <span className="dim" style={{ display: 'block', fontSize: 12 }}>Look like spam: no price, a site ad in the name</span>
      </span>
      <button className={`switch${on ? ' on' : ''}`} aria-label="Show hidden tokens" onClick={(e) => (e.stopPropagation(), toggle())} />
    </div>
  )
}

/* ---------------- shared bits ---------------- */
function Sub({ title, back, children }: { title: string; back: () => void; children: ReactNode }) {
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
const Note = ({ level = 'info', children }: { level?: string; children: ReactNode }) => (
  <div className={`note ${level}`}>
    {level === 'ok' ? I.check(16) : level === 'info' ? I.shield(16) : I.alert(16)}
    <div>{children}</div>
  </div>
)
/** The shared dropdown under the name this file uses. */
const Pick = Dropdown
/** EVM networks of the current mode as dropdown options, each with its logo. */
const chainOptions = (chains: { id: number; name: string }[]) => chains.map((c) => ({ value: c.id, label: c.name, icon: networkLogo('evm', c.id) }))
function useChains(s: WalletState) {
  setUserChains(s.settings.customChains as any, s.settings.hiddenChains)
  return chainsFor(s.settings.mainnet)
}

/* ---------------- tokens added by address ---------------- */
type TokenMap = Record<number, { address: string; symbol: string; decimals: number }[]>
export function CustomTokens({ s, back }: { s: WalletState; back: () => void }) {
  const chains = useChains(s)
  const [chainId, setChainId] = useState(chains.find((c) => c.id === s.settings.evmChainId)?.id ?? chains[0]?.id)
  const [map, setMap] = useState<TokenMap>({})
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [ok, setOk] = useState('')
  useEffect(() => void bg<TokenMap>('tokens:list').then(setMap, () => undefined), [])
  const add = async () => {
    setBusy(true)
    setErr('')
    setOk('')
    try {
      const r = await bg<{ token: { symbol: string; name?: string }; map: TokenMap }>('tokens:add', { chainId, address: address.trim() })
      setMap(r.map)
      setOk(`Added ${r.token.symbol}${r.token.name ? ` (${r.token.name})` : ''}. It will show on Home once the wallet holds a balance`)
      setAddress('')
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const list = map[chainId] || []
  return (
    <Sub title="Custom tokens" back={back}>
      <div className="muted">The wallet finds tokens through network explorers. If a token is missing, add it by contract address: take the address from the project website, not from a chat.</div>
      <div className="group">
        <div className="opt">
          {I.network(18)}
          <div className="grow t">Network</div>
          <Pick value={chainId} options={chainOptions(chains)} onChange={(v) => (setChainId(v), setErr(''), setOk(''))} />
        </div>
      </div>
      <input className="input" placeholder="Token address 0x…" value={address} onChange={(e) => setAddress(e.target.value)} spellCheck={false} autoComplete="off" />
      <button className="btn primary" disabled={busy || !/^0x[0-9a-fA-F]{40}$/.test(address.trim())} onClick={add}>
        {busy ? 'Checking…' : 'Add token by address'}
      </button>
      {err && <Note level="block">{err}</Note>}
      {ok && <Note level="ok">{ok}</Note>}
      {list.length > 0 && (
        <div className="list">
          <div className="section" style={{ margin: '4px 0 2px' }}>Added on {evmChain(chainId)?.name}</div>
          {list.map((t) => (
            <div className="item" key={t.address} style={{ cursor: 'default' }}>
              <TokenIcon symbol={t.symbol} chain="evm" chainId={chainId} size={34} />
              <div className="grow">
                <div className="name">{t.symbol}</div>
                <div className="meta">{short(t.address)}</div>
              </div>
              <button className="ib" title="Remove" onClick={() => bg<TokenMap>('tokens:remove', { chainId, address: t.address }).then(setMap)}>
                {I.x(17)}
              </button>
            </div>
          ))}
        </div>
      )}
    </Sub>
  )
}

/* ---------------- approvals ---------------- */
interface Row {
  chainId: number
  kind: 'erc20' | 'nft'
  token: string
  spender: string
  symbol?: string
  name?: string
  amount: string
  unlimited: boolean
  label?: string
}
interface Scan {
  rows: Row[]
  source: string
  partial: boolean
}
/**
 * Settings → «Approvals»: what the active wallet has allowed contracts to spend on one EVM chain, with «Revoke».
 * The revoke goes through the usual confirmation (simulation, fee, password rules); `confirm` renders it.
 */
export function Approvals({ s, back, confirm }: { s: WalletState; back: () => void; confirm: (p: Preview, done: () => void) => ReactNode }) {
  const chains = useChains(s)
  const [chainId, setChainId] = useState(chains.find((c) => c.id === s.settings.evmChainId)?.id ?? chains[0]?.id)
  const [scan, setScan] = useState<Scan | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [revoking, setRevoking] = useState('')
  const load = async () => {
    setBusy(true)
    setErr('')
    setScan(null)
    try {
      const key = `balances:${s.account}:${s.settings.mainnet ? 'main' : s.settings.localnet ? 'local' : 'test'}`
      const cached = ((await chrome.storage.local.get(key))[key] as Asset[] | undefined) || []
      const tokens = cached.filter((a) => a.chain === 'evm' && a.chainId === chainId && a.id.startsWith('0x')).map((a) => a.id)
      setScan(await bg<Scan>('approvals:scan', { chainId, tokens }))
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void load(), [chainId])
  // the confirmation covers the popup, as the send flow's does
  if (preview) return <div style={{ position: 'fixed', inset: 0, zIndex: 30, background: 'var(--bg)' }}>{confirm(preview, () => (setPreview(null), void load()))}</div>
  const revoke = async (r: Row) => {
    setRevoking(r.token + r.spender)
    setErr('')
    try {
      setPreview(await bg<Preview>('approvals:revoke', { row: r }))
    } catch (e) {
      setErr(errText(e))
    } finally {
      setRevoking('')
    }
  }
  return (
    <Sub title="Approvals" back={back}>
      <div className="muted">Contracts this wallet has allowed to spend its tokens. An unknown contract with unlimited access is the main way wallets get drained: revoke what you do not use.</div>
      <div className="group">
        <div className="opt">
          {I.network(18)}
          <div className="grow t">Network</div>
          <Pick value={chainId} options={chainOptions(chains)} onChange={setChainId} />
        </div>
      </div>
      {busy && <div className="dim" style={{ padding: '6px 0' }}>Looking for approvals…</div>}
      {err && <Note level="block">{err}</Note>}
      {scan && !scan.rows.length && <div className="empty">No active approvals found.</div>}
      {scan && scan.rows.length > 0 && (
        <div className="list">
          {scan.rows.map((r) => (
            <div className="item" key={r.kind + r.token + r.spender} style={{ cursor: 'default', alignItems: 'flex-start' }}>
              <TokenIcon symbol={r.symbol || r.name || '?'} chain="evm" chainId={r.chainId} size={34} />
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="name">{r.kind === 'nft' ? r.name || short(r.token) : r.symbol || short(r.token)}</div>
                <div className="meta">
                  {r.label ? <span style={{ color: 'var(--text-2)' }}>{r.label}</span> : <span style={{ color: 'var(--warn)' }}>Unknown contract</span>} <span style={{ whiteSpace: 'nowrap' }}>· {short(r.spender)}</span>
                </div>
                <div className="meta" style={r.unlimited ? { color: r.label ? 'var(--text-2)' : 'var(--neg)' } : undefined}>
                  {r.kind === 'nft' ? 'All tokens in the collection' : r.unlimited ? 'Unlimited' : r.amount}
                </div>
              </div>
              <button className="btn small" disabled={!!revoking} onClick={() => revoke(r)}>
                {revoking === r.token + r.spender ? 'Preparing…' : 'Revoke'}
              </button>
            </div>
          ))}
        </div>
      )}
      {scan && (
        <div className="dim" style={{ fontSize: 12 }}>
          Source: {scan.source}.{scan.partial ? ' The search is incomplete: old approvals to unknown contracts may be missing.' : ''}
        </div>
      )}
      {scan && !busy && (
        <button className="btn small" onClick={load}>
          {I.refresh(15)} Refresh
        </button>
      )}
    </Sub>
  )
}
