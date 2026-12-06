// The DeFi tab: everything that earns, one block per protocol (logo, name, total, its positions). Each position says
// what was put in, what it earned in dollars and percent, and for how long; an unknown number is «—». The list and
// the history numbers come from the display cache at once (defi-data.ts), then refresh. A protocol's block opens the
// protocol's screen, a position opens its own (value, rate, what was put in and earned, the token in the wallet,
// points, the protocol's site); a position that is a token in the wallet links on to that token's screen and can be
// sent or swapped. Both screens are drawn from the list already on screen: no requests of their own.
import { useEffect, useState, type ReactNode } from 'react'
import { EVM_CHAINS } from '@qwallet/core/evm/chains'
import { DASH, amountText, apyText, chainName, defiSections, earnedTone, heldText, hostText, kindText, positionByKey, positionNumbers, positionTitle, protocolNumbers, receiptOf, sectionOf, signedPct, signedUsd, sinceText, siteOf, tokenExplorer, usdCents, usdText, type ProtocolSection } from '@qwallet/core/defi'
import { holdingKey, type HomeSplit } from '@qwallet/core/holdings'
import type { ShownPosition } from '@qwallet/core/positions/shown'
import { historyMinutes } from '@qwallet/core/defiview'
import type { Asset, WalletState } from '../shared'
import { DEFI_TTL, useDefi } from './defi-data'
import { copyText, short } from './parts'
import { I, TokenIcon } from './ui'

/** a position's network as TokenIcon draws it: the badge of an EVM chain by its id */
const iconChain = (key: string): { chain?: string; chainId?: number } => {
  if (key === 'solana') return { chain: 'solana' }
  const c = EVM_CHAINS.find((x) => x.key === key)
  return c ? { chain: 'evm', chainId: c.id } : {}
}
const llamaLogo = (id: string) => (id !== 'yield-tokens' && id !== 'liquid-staking' ? `https://icons.llamao.fi/icons/protocols/${id}?w=64&h=64` : undefined)
const keyOf = (x: ShownPosition) => x.key || x.id

/** Which DeFi screen is open: the list (null), a protocol's screen, a position's (from the list or from its protocol). */
export type DefiView = null | { protocol?: string; position?: string }
/** Back from a DeFi screen: a position opened from its protocol returns there, the rest to the list. */
export const defiBack = (v: DefiView): DefiView => (v?.position && v.protocol ? { protocol: v.protocol } : null)
/** What a position's token can do in the wallet (the same screens as the coins on Home). */
export interface DefiActs {
  token: (a: Asset) => void
  send?: (a: Asset) => void
  /** the way to swap this coin, or undefined when it cannot be swapped here */
  swap: (a: Asset) => (() => void) | undefined
}

/** Protocol logo: from the provider or DefiLlama's catalogue, else DefiLlama's icon by the protocol id, else a letter. */
export function ProtoLogo({ src, id, name, size = 30 }: { src?: string; id: string; name: string; size?: number }) {
  return <TokenIcon symbol={name} icon={src || llamaLogo(id)} size={size} badge={false} />
}

function PositionRow({ x, logo, open }: { x: ShownPosition; logo?: string; open: () => void }) {
  const n = positionNumbers(x)
  const t0 = x.tokens[0]
  const tone = earnedTone(n.earned)
  return (
    <div className="dpos link" onClick={open} role="button">
      <span className="dicons">
        {x.tokens.length ? (
          x.tokens.slice(0, 2).map((t, i) => (
            <span key={i} style={{ marginLeft: i ? -10 : 0 }}>
              <TokenIcon symbol={t.symbol} icon={t.logo} alt={logo} size={30} {...(i === 0 ? iconChain(x.chain) : {})} />
            </span>
          ))
        ) : (
          <TokenIcon symbol={x.protocol.name} icon={logo} size={30} badge={false} />
        )}
      </span>
      <div className="dbody">
        <div className="dline">
          <span className="dname ell">{positionTitle(x)}</span>
          <b className={x.usd < 0 ? 'neg' : ''}>{usdText(x.usd)}</b>
        </div>
        <div className="dline dim">
          <span className="ell">
            {kindText(x.kind)}
            {x.apy ? ` · ${(x.apy * 100).toFixed(1)}% APY` : ''}
            {t0?.amount !== undefined && x.tokens.length === 1 ? ` · ${amountText(t0.amount)} ${t0.symbol}` : ''}
          </span>
          {x.kind === 'borrow' ? null : n.earned !== undefined ? (
            <span className={`dearn ${tone}`}>
              {signedUsd(n.earned)}
              {n.pct !== undefined ? <i> {signedPct(n.pct)}</i> : null}
            </span>
          ) : (
            <span className="dearn flat" title="No earnings data">{DASH}</span>
          )}
        </div>
        {x.kind === 'borrow' ? null : (
          <div className="dline dfacts">
            <span>{x.kind === 'reward' ? 'Claimable' : `Invested ${n.invested !== undefined ? usdText(n.invested) : DASH}`}</span>
            <span title={x.since ? `Since ${new Date(x.since * 1000).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' })}` : 'First deposit date unknown'}>{n.days !== undefined ? heldText(n.days) : `held ${DASH}`}</span>
          </div>
        )}
      </div>
    </div>
  )
}

function Section({ g, go }: { g: ProtocolSection; go: (v: DefiView) => void }) {
  const chains = g.chains.map(chainName).join(', ')
  return (
    <section className="dsec">
      <div className="dhead link" onClick={() => go({ protocol: g.id })} role="button">
        <ProtoLogo src={g.logo} id={g.id} name={g.name} />
        <div className="grow">
          <div className="t">{g.name}</div>
          <div className="dim">
            {chains} · {g.positions.length} {g.positions.length === 1 ? 'position' : 'positions'}
          </div>
        </div>
        <div className="val">
          <b className={g.usd < 0 ? 'neg' : ''}>{usdText(g.usd)}</b>
          {g.earned !== undefined ? <span className={`dearn ${earnedTone(g.earned)}`}>{signedUsd(g.earned)}</span> : null}
        </div>
        <span style={{ color: 'var(--text-3)' }}>{I.next(14, 'bold')}</span>
      </div>
      {g.positions.map((x) => (
        <PositionRow key={keyOf(x)} x={x} logo={g.logo || llamaLogo(g.id)} open={() => go({ position: keyOf(x) })} />
      ))}
    </section>
  )
}

/** A screen's top line inside the tab: back and the title (as Settings' own pages). */
function Top({ title, back }: { title: string; back: () => void }) {
  return (
    <div className="dtopline">
      <button className="ib" onClick={back} aria-label="Back">
        {I.back()}
      </button>
      <div className="ell">{title}</div>
    </div>
  )
}
/** One fact of a screen: the name on the left, the value on the right; a link or a copy button when `onClick`. */
function Fact({ k, v, tone, onClick, icon }: { k: string; v: ReactNode; tone?: string; onClick?: () => void; icon?: ReactNode }) {
  return (
    <div className={`dfact${onClick ? ' link' : ''}`} onClick={onClick} role={onClick ? 'button' : undefined}>
      <span className="dim">{k}</span>
      <span className={tone}>
        {v}
        {icon}
      </span>
    </div>
  )
}
const TONE_CLASS: Record<string, string> = { good: 'pos', bad: 'neg', warn: 'warn' }

/** A protocol's screen: logo, name, its site, the total and what it earned, its positions. */
function ProtocolScreen({ g, go, back }: { g: ProtocolSection; go: (v: DefiView) => void; back: () => void }) {
  const n = protocolNumbers(g)
  const site = siteOf(g.url)
  return (
    <>
      <Top title={g.name} back={back} />
      <div className="dhero">
        <ProtoLogo src={g.logo} id={g.id} name={g.name} size={48} />
        <div className="grow">
          <div className="t">{g.name}</div>
          <div className="dim">
            {g.chains.map(chainName).join(', ')} · {g.positions.length} {g.positions.length === 1 ? 'position' : 'positions'}
          </div>
        </div>
      </div>
      <div>
        <div className="dim">In protocol</div>
        <div className={`big${n.usd < 0 ? ' neg' : ''}`}>{usdCents(n.usd)}</div>
        {n.earned !== undefined ? (
          <div className={`dearn ${earnedTone(n.earned)}`} style={{ fontSize: 13, marginTop: 2 }}>
            {signedUsd(n.earned)}
            {n.pct !== undefined ? <i> {signedPct(n.pct)}</i> : null} <span className="dim">earned</span>
          </div>
        ) : null}
      </div>
      {site ? (
        <a className="btn small" href={site} target="_blank" rel="noreferrer" style={{ justifySelf: 'start' }}>
          {I.external(15)} Open {hostText(site)}
        </a>
      ) : null}
      <section className="dsec dfacts-box">
        <Fact k="Invested" v={n.invested !== undefined ? usdText(n.invested) : DASH} />
        <Fact k="Earned" v={n.earned !== undefined ? signedUsd(n.earned) + (n.pct !== undefined ? '  ' + signedPct(n.pct) : '') : DASH} tone={earnedTone(n.earned)} />
        <Fact k="First deposit" v={sinceText(n.since) || DASH} />
      </section>
      <section className="dsec">
        {g.positions.map((x) => (
          <PositionRow key={keyOf(x)} x={x} logo={g.logo || llamaLogo(g.id)} open={() => go({ protocol: g.id, position: keyOf(x) })} />
        ))}
      </section>
    </>
  )
}

/**
 * A position's screen: what it is worth and earns, what was put in and since when, the token in the wallet with its
 * contract, the points, and what can be done: send or swap the token (its own screen), open the protocol's site.
 */
function PositionScreen({ s, x, g, asset, acts, go, back }: { s: WalletState; x: ShownPosition; g?: ProtocolSection; asset?: Asset; acts: DefiActs; go: (v: DefiView) => void; back: () => void }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => setCopied(false), [x.key])
  const n = positionNumbers(x)
  const debt = x.kind === 'borrow' || x.usd < 0
  // rewards waiting to be claimed: nothing was put in, all of it is earned
  const reward = x.kind === 'reward'
  const logo = (g && (g.logo || llamaLogo(g.id))) || x.protocol.logo || llamaLogo(x.protocol.id)
  const receipt = receiptOf(x)
  const receiptSymbol = asset?.symbol || (x.tokens.length === 1 ? x.tokens[0].symbol : undefined)
  const explorer = receipt ? tokenExplorer(receipt.chain, receipt.address, receipt.chain === 'solana' ? undefined : s.evm) : undefined
  const site = siteOf(x.protocol.url || g?.url)
  const swap = asset ? acts.swap(asset) : undefined
  const t0 = x.tokens.length === 1 ? x.tokens[0] : undefined
  const earnedText = n.earned !== undefined ? signedUsd(n.earned) + (n.pct !== undefined ? '  ' + signedPct(n.pct) : '') : DASH
  return (
    <>
      <Top title={positionTitle(x)} back={back} />
      <div className="dhero">
        <span className="dicons">
          {(x.tokens.length ? x.tokens.slice(0, 2) : [{ symbol: x.protocol.name, logo }]).map((t, i) => (
            <span key={i} style={{ marginLeft: i ? -14 : 0 }}>
              <TokenIcon symbol={t.symbol} icon={t.logo} alt={logo} size={44} {...(i === 0 ? iconChain(x.chain) : {})} />
            </span>
          ))}
        </span>
        <div className={`grow${g ? ' link' : ''}`} onClick={g ? () => go({ protocol: g.id }) : undefined} role={g ? 'button' : undefined}>
          <div className="dproto">
            <TokenIcon symbol={x.protocol.name} icon={logo} size={18} badge={false} />
            <span className="ell">{g?.name || x.protocol.name}</span>
            {g ? <span style={{ color: 'var(--text-3)' }}>{I.next(12, 'bold')}</span> : null}
          </div>
          <div className="dim">
            {kindText(x.kind)} · {chainName(x.chain)}
          </div>
        </div>
      </div>
      <div>
        <div className={`big${x.usd < 0 ? ' neg' : ''}`}>{usdCents(x.usd)}</div>
        {t0?.amount !== undefined ? (
          <div className="muted" style={{ fontSize: 13.5 }}>
            {amountText(t0.amount)} {t0.symbol}
          </div>
        ) : null}
        {!debt && n.earned !== undefined ? (
          <div className={`dearn ${earnedTone(n.earned)}`} style={{ fontSize: 13, marginTop: 2 }}>
            {earnedText} <span className="dim">earned</span>
          </div>
        ) : null}
      </div>
      {!(asset && acts.send) && !swap && site ? (
        // nothing to do with the token here: the site alone, as on the protocol's screen
        <a className="btn small" href={site} target="_blank" rel="noreferrer" style={{ justifySelf: 'start' }}>
          {I.external(15)} Open {hostText(site)}
        </a>
      ) : (asset && acts.send) || swap ? (
        <div className="actions">
          {asset && acts.send ? (
            <button className="act" onClick={() => acts.send!(asset)}>
              <span>{I.send(20, 'bold')}</span>Send
            </button>
          ) : null}
          {swap ? (
            <button className="act" onClick={swap}>
              <span>{I.swap(20, 'bold')}</span>Swap
            </button>
          ) : null}
          {site ? (
            <a className="act" href={site} target="_blank" rel="noreferrer">
              <span>{I.globe(19, 'bold')}</span>Site
            </a>
          ) : null}
        </div>
      ) : null}
      <section className="dsec dfacts-box">
        <Fact k={debt ? 'Rate' : 'Yield'} v={apyText(x.apy) || DASH} />
        {debt ? null : (
          <>
            {reward ? null : <Fact k="Invested" v={n.invested !== undefined ? usdText(n.invested) : DASH} />}
            <Fact k={reward ? 'Claimable' : 'Earned'} v={earnedText} tone={earnedTone(n.earned)} />
            <Fact k="Held" v={n.days !== undefined ? `${heldText(n.days)}, ${sinceText(x.since)}` : DASH} />
          </>
        )}
        {(x.details || []).map((d, i) => (
          <Fact key={i} k={d.label} v={d.value} tone={d.tone ? TONE_CLASS[d.tone] : undefined} />
        ))}
      </section>
      {x.tokens.length > 1 ? (
        <section className="dsec dfacts-box">
          {x.tokens.map((t, i) => (
            <Fact key={i} k={t.symbol} v={t.amount !== undefined ? amountText(t.amount) : DASH} />
          ))}
        </section>
      ) : null}
      {receipt ? (
        <section className="dsec dfacts-box">
          <Fact k="Position token" v={receiptSymbol || short(receipt.address)} />
          <Fact k="Contract" v={short(receipt.address) + ' '} onClick={() => void copyText(receipt.address).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))} icon={copied ? <span className="ok">{I.check(14, 'bold')}</span> : I.copy(14)} />
          {explorer ? (
            <a className="dfact link" href={explorer} target="_blank" rel="noreferrer">
              <span className="dim">Explorer</span>
              <span>
                {hostText(explorer)} {I.external(14)}
              </span>
            </a>
          ) : null}
          {asset ? <Fact k="In wallet" v={`${amountText(Number(asset.ui) || 0)} ${asset.symbol} `} onClick={() => acts.token(asset)} icon={I.next(13, 'bold')} /> : null}
        </section>
      ) : null}
      {x.points?.length ? (
        <section className="dsec dfacts-box">
          {x.points.map((p, i) => {
            const v = p.total !== undefined ? `${amountText(p.total)} pts` : p.perDay !== undefined ? `≈${amountText(p.perDay)} a day` : p.multiplier ? `×${p.multiplier}` : p.url ? 'on the site' : 'accruing'
            const url = siteOf(p.url)
            return url ? (
              <a key={i} className="dfact link" href={url} target="_blank" rel="noreferrer">
                <span className="dim">{p.program}</span>
                <span>
                  {v} {I.external(14)}
                </span>
              </a>
            ) : (
              <Fact key={i} k={p.program} v={v} />
            )
          })}
          {x.points.some((p) => p.note) ? <div className="dim dnote">{x.points.find((p) => p.note)!.note}</div> : null}
        </section>
      ) : null}
      {!debt && ((!reward && n.invested === undefined) || n.days === undefined) ? <div className="dim">Invested, earnings and time held come from the wallet transaction history or from the protocol. A dash means there is no data.</div> : null}
    </>
  )
}

/**
 * The DeFi tab under the staking entries, or one of its screens (`view`, kept by Home so it survives the token's own
 * screens). `split`: Home's split, for the coins no position covers yet.
 */
export function DeFi({ s, split, assets, view, go, acts, head }: { s: WalletState; split: HomeSplit<Asset>; assets: Asset[]; view: DefiView; go: (v: DefiView) => void; acts: DefiActs; head?: ReactNode }) {
  const d = useDefi(s, DEFI_TTL)
  const list = [...(d.v?.positions || []), ...split.loose]
  const sections = defiSections(list)
  // a screen shows the newest numbers of its position; one that is gone (closed, another wallet) goes back to the list
  const pos = view?.position ? positionByKey(list, view.position) : undefined
  const proto = view?.protocol ? sections.find((g) => g.id === view.protocol) : undefined
  const gone = !!view && !!d.v && !pos && !proto
  useEffect(() => void (gone && go(null)), [gone])
  if (!s.settings.mainnet)
    return (
      <>
        {head}
        <div className="empty">
          <span style={{ color: 'var(--text-2)' }}>{I.layers(26)}</span>
          Deposits, staking and liquidity pools with earnings will show up here once you turn on mainnet in settings.
        </div>
      </>
    )
  const byKey = new Map(assets.map((a) => [holdingKey(a), a]))
  const assetOf = (x: ShownPosition) => (x.held ? byKey.get(x.held) : undefined)
  if (pos) return <PositionScreen s={s} x={pos} g={sectionOf(sections, pos)} asset={assetOf(pos)} acts={acts} go={go} back={() => go(defiBack(view))} />
  if (proto) return <ProtocolScreen g={proto} go={go} back={() => go(null)} />
  const total = list.reduce((n, x) => n + x.usd, 0)
  const known = list.filter((x) => x.earned !== undefined)
  const earned = known.reduce((n, x) => n + (x.earned || 0), 0)
  return (
    <>
      {head}
      <div className="dtop">
        <div className="grow">
          <div className="dim">In protocols</div>
          <div className="big">{usdCents(total)}</div>
          {known.length ? (
            <div className={`dearn ${earnedTone(earned)}`} style={{ fontSize: 13, marginTop: 2 }}>
              {signedUsd(earned)} <span className="dim">earned</span>
            </div>
          ) : null}
        </div>
        <button className="btn small" disabled={d.updating} onClick={d.refresh}>
          {d.updating ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {d.error && <div className="note block">{d.error}</div>}
      {d.updating && d.history && d.history.total >= 20 && d.history.done < d.history.total ? (
        <div className="dim">
          Reading Solana history: {d.history.done} of {d.history.total} transactions, about {historyMinutes(d.history)} min left. This happens only the first time, after that only new ones load. You can close the window, progress is saved.
        </div>
      ) : null}
      {!d.v && d.updating && <div className="dim">Counting positions…</div>}
      {d.v && !list.length && !d.updating && <div className="empty">No protocol positions yet.</div>}
      {sections.map((g) => (
        <Section key={g.id} g={g} go={go} />
      ))}
      {d.v?.noSolHistory && list.some((x) => x.chain === 'solana' && x.invested === undefined && x.kind !== 'borrow') ? (
        <div className="note">Invested, earnings and time held on Solana come from transaction history. Public Solana nodes keep only the last 24 hours of it: add your own Solana RPC in settings (a free Helius key works).</div>
      ) : null}
      {list.length > 0 && <div className="dim">Invested, earnings and time held come from the wallet transaction history or from the protocol, as in the QWallet tracker. A dash means there is no data.</div>}
      {d.v?.kept ? <div className="dim">Some protocols did not respond: their positions are from last time.</div> : null}
      {d.v && d.v.failed.length > 0 && !d.v.kept ? <div className="dim">No response from: {(d.v.sources || []).filter((x) => x.state === 'error').map((x) => x.name).join(', ') || d.v.failed.join(', ')}</div> : null}
    </>
  )
}
