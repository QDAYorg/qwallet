// The DeFi tab and its row on Home, the same as the extension's (core/defi.ts): one block per protocol (logo, name,
// total, its positions); each position says what was put in, what it earned in dollars and percent, and for how
// long, «—» where nobody knows. A protocol's block opens the protocol's screen, a position opens its own screen
// (value, rate, what was put in and earned, the token in the wallet, points, the protocol's site); a position that is
// a token in the wallet links on to that token's screen and can be sent or swapped from there. Both screens are drawn
// from the list already on screen: no requests of their own.
import * as Clipboard from 'expo-clipboard'
import { useEffect, useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { EVM_CHAINS } from '@qwallet/core/evm/chains'
import { DASH, amountText, apyText, chainName, defiSections, earnedTone, heldText, hostText, kindText, positionByKey, positionNumbers, positionTitle, protocolNumbers, receiptOf, sectionOf, signedPct, signedUsd, sinceText, siteOf, tokenExplorer, usdCents, usdText, type ProtocolSection } from '@qwallet/core/defi'
import { holdingKey, type HomeSplit } from '@qwallet/core/holdings'
import type { ShownPosition } from '@qwallet/core/positions/shown'
import { historyMinutes, type DefiState } from '@qwallet/core/defiview'
import { Action, Actions, Btn, C, Icon, Note, T, TokenIcon } from './ui'
import { DEFI_TTL, defi, defiOwner, useDefi } from './defi-data'
import { DEMO } from './demo'
import { openInApp } from './links'
import type { Asset, Store } from './wallet'

const Dim = ({ children, style, lines }: { children: React.ReactNode; style?: any; lines?: number }) => (
  <T numberOfLines={lines} style={[{ color: C.text3, fontSize: 13 }, style]}>
    {children}
  </T>
)
const TONE: Record<string, string> = { pos: C.pos, neg: C.neg, flat: C.text3 }
const DETAIL_TONE: Record<string, string> = { good: C.pos, bad: C.neg, warn: C.warn }
const iconChain = (key: string): { chain?: string; chainId?: number } => {
  if (key === 'solana') return { chain: 'solana' }
  const c = EVM_CHAINS.find((x) => x.key === key)
  return c ? { chain: 'evm', chainId: c.id } : {}
}
/** DefiLlama's logo by the protocol id, for a protocol whose provider gave none (not for the wallet's own groups) */
const llamaLogo = (id: string) => (id === 'yield-tokens' || id === 'liquid-staking' ? undefined : `https://icons.llamao.fi/icons/protocols/${id}?w=64&h=64`)
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`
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

/** A tinted block: its tint reaches into the page margin, so its content stays on the page's edges. */
const Block = ({ children, style }: { children: ReactNode; style?: any }) => <View style={[{ marginHorizontal: -12, paddingHorizontal: 12, borderRadius: 16, backgroundColor: C.raise }, style]}>{children}</View>
/** A screen's top line inside the tab: back and the title (as Settings' own screens). */
function Top({ title, back }: { title: string; back: () => void }) {
  return (
    <Pressable onPress={back} hitSlop={8} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 4 }}>
      <Icon name="back" size={20} />
      <T w="s" numberOfLines={1} style={{ fontSize: 17, flexShrink: 1 }}>
        {title}
      </T>
    </Pressable>
  )
}
/** The protocol's site, in the wallet's own browser (the Browser tab; back from it returns here). */
const SiteButton = ({ site }: { site: string }) => (
  <View style={{ alignItems: 'flex-start' }}>
    <Btn small icon="external" title={`Open ${hostText(site)}`} onPress={() => void openInApp(site)} />
  </View>
)
/** One fact of a screen: the name on the left, the value on the right. */
function Fact({ k, v, color, first, onPress, right }: { k: string; v: ReactNode; color?: string; first?: boolean; onPress?: () => void; right?: ReactNode }) {
  return (
    <Pressable disabled={!onPress} onPress={onPress} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 }, !first && { borderTopWidth: 1, borderColor: C.line }, pressed && { opacity: 0.7 }]}>
      <Dim style={{ fontSize: 14, flex: 1 }}>{k}</Dim>
      {typeof v === 'string' ? <T style={{ fontSize: 14.5, color: color || C.text, flexShrink: 1, textAlign: 'right' }}>{v}</T> : v}
      {right}
    </Pressable>
  )
}

function PositionRow({ x, logo, open, first }: { x: ShownPosition; logo?: string; open: () => void; first: boolean }) {
  const n = positionNumbers(x)
  const t0 = x.tokens[0]
  const debt = x.kind === 'borrow'
  return (
    <Pressable onPress={open} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 12, borderTopWidth: first ? 0 : 1, borderColor: C.line }, pressed && { opacity: 0.7 }]}>
      <View style={{ flexDirection: 'row', paddingTop: 1 }}>
        {x.tokens.length ? (
          x.tokens.slice(0, 2).map((t, i) => (
            <View key={i} style={{ marginLeft: i ? -10 : 0 }}>
              <TokenIcon symbol={t.symbol} icon={t.logo} alt={logo} size={32} {...(i === 0 ? iconChain(x.chain) : {})} />
            </View>
          ))
        ) : (
          <TokenIcon symbol={x.protocol.name} icon={logo} size={32} badge={false} />
        )}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
          <T w="s" numberOfLines={1} style={{ flex: 1 }}>
            {positionTitle(x)}
          </T>
          <T w="s" style={{ color: x.usd < 0 ? C.neg : C.text }}>
            {usdText(x.usd)}
          </T>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
          <Dim lines={1} style={{ flex: 1, fontSize: 12.5 }}>
            {kindText(x.kind)}
            {x.apy ? ` · ${(x.apy * 100).toFixed(1)}% APY` : ''}
            {t0?.amount !== undefined && x.tokens.length === 1 ? ` · ${amountText(t0.amount)} ${t0.symbol}` : ''}
          </Dim>
          {debt ? null : (
            <T w="m" style={{ fontSize: 12.5, color: TONE[earnedTone(n.earned)] }}>
              {n.earned !== undefined ? signedUsd(n.earned) + (n.pct !== undefined ? '  ' + signedPct(n.pct) : '') : DASH}
            </T>
          )}
        </View>
        {debt ? null : (
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
            <T style={{ flex: 1, fontSize: 12, color: C.text2 }}>{x.kind === 'reward' ? 'Claimable' : `Invested ${n.invested !== undefined ? usdText(n.invested) : DASH}`}</T>
            <T style={{ fontSize: 12, color: C.text2 }}>{n.days !== undefined ? heldText(n.days) : `held ${DASH}`}</T>
          </View>
        )}
      </View>
    </Pressable>
  )
}

function Section({ g, go }: { g: ProtocolSection; go: (v: DefiView) => void }) {
  const logo = g.logo || llamaLogo(g.id)
  return (
    <Block>
      <Pressable onPress={() => go({ protocol: g.id })} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 13, paddingBottom: 12, borderBottomWidth: 1, borderColor: C.line }, pressed && { opacity: 0.7 }]}>
        <TokenIcon symbol={g.name} icon={logo} size={34} badge={false} />
        <View style={{ flex: 1 }}>
          <T w="s" style={{ fontSize: 16 }}>
            {g.name}
          </T>
          <Dim style={{ fontSize: 12.5 }}>
            {g.chains.map(chainName).join(', ')} · {g.positions.length} {g.positions.length === 1 ? 'position' : 'positions'}
          </Dim>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <T w="s" style={{ fontSize: 16, color: g.usd < 0 ? C.neg : C.text }}>
            {usdText(g.usd)}
          </T>
          {g.earned !== undefined ? (
            <T w="m" style={{ fontSize: 12.5, color: TONE[earnedTone(g.earned)] }}>
              {signedUsd(g.earned)}
            </T>
          ) : null}
        </View>
        <Icon name="next" size={14} color={C.text3} weight="bold" />
      </Pressable>
      {g.positions.map((x, i) => (
        <PositionRow key={keyOf(x)} x={x} logo={logo} open={() => go({ position: keyOf(x) })} first={i === 0} />
      ))}
    </Block>
  )
}

/** A protocol's screen: logo, name, its site, the total and what it earned, its positions. */
function ProtocolScreen({ g, go, back }: { g: ProtocolSection; go: (v: DefiView) => void; back: () => void }) {
  const logo = g.logo || llamaLogo(g.id)
  const n = protocolNumbers(g)
  const site = siteOf(g.url)
  return (
    <View style={{ gap: 18 }}>
      <Top title={g.name} back={back} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <TokenIcon symbol={g.name} icon={logo} size={52} badge={false} />
        <View style={{ flex: 1 }}>
          <T w="s" style={{ fontSize: 20 }}>
            {g.name}
          </T>
          <Dim>
            {g.chains.map(chainName).join(', ')} · {g.positions.length} {g.positions.length === 1 ? 'position' : 'positions'}
          </Dim>
        </View>
      </View>
      <View>
        <Dim>In protocol</Dim>
        <T w="dot" style={{ fontSize: 32, letterSpacing: -1.4, color: n.usd < 0 ? C.neg : C.text  }}>
          {usdCents(n.usd)}
        </T>
        {n.earned !== undefined ? (
          <T w="m" style={{ color: TONE[earnedTone(n.earned)], fontSize: 13.5 }}>
            {signedUsd(n.earned)}
            {n.pct !== undefined ? '  ' + signedPct(n.pct) : ''} <T style={{ color: C.text3, fontSize: 13.5 }}>earned</T>
          </T>
        ) : null}
      </View>
      {site ? <SiteButton site={site} /> : null}
      <Block>
        <Fact first k="Invested" v={n.invested !== undefined ? usdText(n.invested) : DASH} />
        <Fact k="Earned" v={n.earned !== undefined ? signedUsd(n.earned) + (n.pct !== undefined ? '  ' + signedPct(n.pct) : '') : DASH} color={TONE[earnedTone(n.earned)]} />
        <Fact k="First deposit" v={sinceText(n.since) || DASH} />
      </Block>
      <Block>
        {g.positions.map((x, i) => (
          <PositionRow key={keyOf(x)} x={x} logo={logo} open={() => go({ protocol: g.id, position: keyOf(x) })} first={i === 0} />
        ))}
      </Block>
    </View>
  )
}

/**
 * A position's screen: what it is worth and earns, what was put in and since when, the token in the wallet with its
 * contract, the points, and what can be done: send or swap the token (its own screen), open the protocol's site.
 */
function PositionScreen({ s, x, g, asset, acts, go, back }: { s: Store; x: ShownPosition; g?: ProtocolSection; asset?: Asset; acts: DefiActs; go: (v: DefiView) => void; back: () => void }) {
  const [copied, setCopied] = useState(false)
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
  const copy = (a: string) => void Clipboard.setStringAsync(a).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))
  useEffect(() => setCopied(false), [x.key])
  return (
    <View style={{ gap: 18 }}>
      <Top title={positionTitle(x)} back={back} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <View style={{ flexDirection: 'row' }}>
          {(x.tokens.length ? x.tokens.slice(0, 2) : [{ symbol: x.protocol.name, logo }]).map((t, i) => (
            <View key={i} style={{ marginLeft: i ? -14 : 0 }}>
              <TokenIcon symbol={t.symbol} icon={t.logo} alt={logo} size={48} {...(i === 0 ? iconChain(x.chain) : {})} />
            </View>
          ))}
        </View>
        <Pressable disabled={!g} onPress={g ? () => go({ protocol: g.id }) : undefined} style={({ pressed }) => [{ flex: 1 }, pressed && { opacity: 0.7 }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <TokenIcon symbol={x.protocol.name} icon={logo} size={18} badge={false} />
            <T w="m" numberOfLines={1} style={{ fontSize: 14.5, flexShrink: 1 }}>
              {g?.name || x.protocol.name}
            </T>
            {g ? <Icon name="next" size={12} color={C.text3} weight="bold" /> : null}
          </View>
          <Dim>
            {kindText(x.kind)} · {chainName(x.chain)}
          </Dim>
        </Pressable>
      </View>
      <View>
        <T w="dot" style={{ fontSize: 32, letterSpacing: -1.4, color: x.usd < 0 ? C.neg : C.text  }}>
          {usdCents(x.usd)}
        </T>
        {t0?.amount !== undefined ? (
          <T style={{ color: C.text2, fontSize: 14 }}>
            {amountText(t0.amount)} {t0.symbol}
          </T>
        ) : null}
        {!debt && n.earned !== undefined ? (
          <T w="m" style={{ color: TONE[earnedTone(n.earned)], fontSize: 13.5, marginTop: 2 }}>
            {signedUsd(n.earned)}
            {n.pct !== undefined ? '  ' + signedPct(n.pct) : ''} <T style={{ color: C.text3, fontSize: 13.5 }}>earned</T>
          </T>
        ) : null}
      </View>
      {!(asset && acts.send) && !swap && site ? (
        // nothing to do with the token here: the site alone, as on the protocol's screen
        <SiteButton site={site} />
      ) : (asset && acts.send) || swap ? (
        <Actions>
          {asset && acts.send ? <Action icon="send" label="Send" onPress={() => acts.send!(asset)} /> : null}
          {swap ? <Action icon="swap" label="Swap" onPress={swap} /> : null}
          {site ? <Action icon="globe" label="Site" onPress={() => void openInApp(site)} /> : null}
        </Actions>
      ) : null}
      <Block>
        <Fact first k={debt ? 'Rate' : 'Yield'} v={apyText(x.apy) || DASH} />
        {debt ? null : (
          <>
            {reward ? null : <Fact k="Invested" v={n.invested !== undefined ? usdText(n.invested) : DASH} />}
            <Fact k={reward ? 'Claimable' : 'Earned'} v={n.earned !== undefined ? signedUsd(n.earned) + (n.pct !== undefined ? '  ' + signedPct(n.pct) : '') : DASH} color={TONE[earnedTone(n.earned)]} />
            <Fact k="Held" v={n.days !== undefined ? `${heldText(n.days)}, ${sinceText(x.since)}` : DASH} />
          </>
        )}
        {(x.details || []).map((d, i) => (
          <Fact key={i} k={d.label} v={d.value} color={d.tone ? DETAIL_TONE[d.tone] : undefined} />
        ))}
      </Block>
      {x.tokens.length > 1 ? (
        <Block>
          {x.tokens.map((t, i) => (
            <View key={i} style={[{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11 }, i > 0 && { borderTopWidth: 1, borderColor: C.line }]}>
              <TokenIcon symbol={t.symbol} icon={t.logo} size={28} badge={false} />
              <T w="m" style={{ flex: 1 }}>
                {t.symbol}
              </T>
              <T style={{ color: C.text2 }}>{t.amount !== undefined ? amountText(t.amount) : DASH}</T>
            </View>
          ))}
        </Block>
      ) : null}
      {receipt ? (
        <Block>
          <Fact first k="Position token" v={receiptSymbol || short(receipt.address)} />
          <Fact k="Contract" v={short(receipt.address)} onPress={() => copy(receipt.address)} right={<Icon name={copied ? 'check' : 'copy'} size={15} color={copied ? C.text : C.text2} />} />
          {explorer ? <Fact k="Explorer" v={hostText(explorer)} onPress={() => void openInApp(explorer)} right={<Icon name="external" size={15} color={C.text2} />} /> : null}
          {asset ? <Fact k="In wallet" v={`${amountText(Number(asset.ui) || 0)} ${asset.symbol}`} onPress={() => acts.token(asset)} right={<Icon name="next" size={14} color={C.text3} weight="bold" />} /> : null}
        </Block>
      ) : null}
      {x.points?.length ? (
        <Block>
          {x.points.map((p, i) => (
            <Fact
              key={i}
              first={i === 0}
              k={p.program}
              v={p.total !== undefined ? `${amountText(p.total)} pts` : p.perDay !== undefined ? `≈${amountText(p.perDay)} a day` : p.multiplier ? `×${p.multiplier}` : p.url ? 'on the site' : 'accruing'}
              onPress={siteOf(p.url) ? () => void openInApp(p.url) : undefined}
              right={siteOf(p.url) ? <Icon name="external" size={15} color={C.text2} /> : undefined}
            />
          ))}
          {x.points.some((p) => p.note) ? <Dim style={{ paddingBottom: 12, fontSize: 12.5 }}>{x.points.find((p) => p.note)!.note}</Dim> : null}
        </Block>
      ) : null}
      {!debt && ((!reward && n.invested === undefined) || n.days === undefined) ? <Dim style={{ fontSize: 12.5, lineHeight: 18 }}>Invested, earnings and time held come from the wallet transaction history or the protocol data. Where there is no data, you see a dash.</Dim> : null}
    </View>
  )
}

/** the last pull the DeFi tab has answered: a newer one asks the protocols even inside DEFI_TTL */
let defiPulled = 0

/**
 * The DeFi tab under the staking entries (`head`), or one of its screens (`view`, kept by Home so it survives the
 * token's own screens and the protocol's site). `split`: Home's split, for the coins no position covers yet.
 */
export function DeFiTab({ s, pulled, split, assets, view, go, acts, head }: { s: Store; pulled: number; split: HomeSplit<Asset>; assets: Asset[]; view: DefiView; go: (v: DefiView) => void; acts: DefiActs; head?: ReactNode }) {
  const [force] = useState(() => {
    const f = pulled !== defiPulled
    defiPulled = pulled
    return f
  })
  const d = useDefi(s, DEMO ? null : DEFI_TTL)
  // a pull to refresh: the protocols at once
  useEffect(() => {
    const o = force && !DEMO ? defiOwner(s) : null
    if (o) void defi.refresh(o)
  }, [])
  const list = [...(d.v?.positions || []), ...split.loose]
  const sections = defiSections(list)
  // a screen shows the newest numbers of its position; one that is gone (closed, another wallet) goes back to the list
  const pos = view?.position ? positionByKey(list, view.position) : undefined
  const proto = view?.protocol ? sections.find((g) => g.id === view.protocol) : undefined
  const gone = !!view && !!d.v && !pos && !proto
  useEffect(() => void (gone && go(null)), [gone])
  if (!s.settings.mainnet && !DEMO)
    return (
      <>
        {head}
        <View style={{ alignItems: 'center', gap: 14, paddingVertical: 50 }}>
          <Icon name="layers" size={30} color={C.text3} />
          <T style={{ color: C.text2, textAlign: 'center', lineHeight: 21 }}>Deposits, staking and liquidity pools that earn will show here once you turn on mainnet in settings.</T>
        </View>
      </>
    )
  const byKey = new Map(assets.map((a) => [holdingKey(a), a]))
  const assetOf = (x: ShownPosition) => (x.held ? byKey.get(x.held) : undefined)
  if (pos) return <PositionScreen s={s} x={pos} g={sectionOf(sections, pos)} asset={assetOf(pos)} acts={acts} go={go} back={() => go(defiBack(view))} />
  if (proto) return <ProtocolScreen g={proto} go={go} back={() => go(null)} />
  const total = list.reduce((n, x) => n + x.usd, 0)
  const known = list.filter((x) => x.earned !== undefined)
  const earned = known.reduce((n, x) => n + (x.earned || 0), 0)
  const busy = !DEMO && d.updating
  return (
    <>
      {head}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', paddingTop: 8 }}>
        <View style={{ flex: 1 }}>
          <Dim>In protocols</Dim>
          <T w="dot" style={{ fontSize: 32, letterSpacing: -1.4 }}>
            {usdCents(total)}
          </T>
          {known.length ? (
            <T w="m" style={{ color: TONE[earnedTone(earned)], fontSize: 13.5 }}>
              {signedUsd(earned)} <T style={{ color: C.text3, fontSize: 13.5 }}>earned</T>
            </T>
          ) : null}
        </View>
        <Btn small title={busy ? 'Refreshing…' : 'Refresh'} disabled={busy} onPress={d.refresh} />
      </View>
      {d.error && !DEMO ? <Note level="block" text={d.error} /> : null}
      {busy && d.history && d.history.total >= 20 && d.history.done < d.history.total ? (
        <Dim>
          Reading Solana history: {d.history.done} of {d.history.total} transactions, about {historyMinutes(d.history)} min left. This happens only once: after that only new ones load. You can leave, progress is saved.
        </Dim>
      ) : null}
      {!d.v && busy ? <Dim>Counting positions…</Dim> : null}
      {d.v && !list.length && !busy ? <T style={{ color: C.text2, textAlign: 'center', paddingVertical: 30 }}>No protocol positions yet.</T> : null}
      {sections.map((g) => (
        <Section key={g.id} g={g} go={go} />
      ))}
      {list.length ? <Dim style={{ fontSize: 12.5, lineHeight: 18 }}>Invested, earnings and time held come from the wallet transaction history or the protocol data, as in the QWallet tracker. Where there is no data, you see a dash.</Dim> : null}
      {d.v?.kept && !busy ? <Dim>Some protocols did not respond: their positions are from last time.</Dim> : null}
      {d.v && d.v.failed.length > 0 && !d.v.kept && !busy ? <Dim>No response: {(d.v.sources || []).filter((x) => x.state === 'error').map((x) => x.name).join(', ') || d.v.failed.join(', ')}</Dim> : null}
    </>
  )
}

/**
 * The way into DeFi from Home, under the wallet's coins: the logos of the largest protocols, how many positions and
 * their value (part of the total above).
 */
export function DefiEntry({ split, st, open }: { split: HomeSplit<Asset>; st: DefiState; open: () => void }) {
  const list = [...(st.v?.positions || []), ...split.loose]
  const groups = defiSections(list)
  const known = list.filter((x) => x.earned !== undefined)
  const earned = known.reduce((n, x) => n + (x.earned || 0), 0)
  return (
    <Pressable onPress={open} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 11 }, pressed && { opacity: 0.7 }]}>
      <View style={{ width: 40, height: 40 }}>
        {groups.length > 1 ? (
          <>
            <View style={{ position: 'absolute', left: 0, top: 0 }}>
              <TokenIcon symbol={groups[0].name} icon={groups[0].logo || llamaLogo(groups[0].id)} size={27} badge={false} />
            </View>
            <View style={{ position: 'absolute', right: 0, bottom: 0, borderRadius: 16, borderWidth: 2, borderColor: C.bg }}>
              <TokenIcon symbol={groups[1].name} icon={groups[1].logo || llamaLogo(groups[1].id)} size={25} badge={false} />
            </View>
          </>
        ) : groups.length ? (
          <TokenIcon symbol={groups[0].name} icon={groups[0].logo || llamaLogo(groups[0].id)} size={40} badge={false} />
        ) : (
          <View style={{ width: 40, height: 40, borderRadius: 13, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="layers" size={19} color={C.text2} />
          </View>
        )}
      </View>
      <View style={{ flex: 1 }}>
        <T w="s" style={{ fontSize: 15.5 }}>
          DeFi
        </T>
        <Dim>
          {list.length
            ? `${list.length} ${list.length === 1 ? 'position' : 'positions'}, ${groups.length} ${groups.length === 1 ? 'protocol' : 'protocols'}`
            : st.updating
              ? 'Looking for protocol positions…'
              : st.v
                ? 'No protocol positions'
                : 'Deposits, staking, pools'}
        </Dim>
      </View>
      {list.length ? (
        <View style={{ alignItems: 'flex-end' }}>
          <T w="s" style={{ fontSize: 15.5 }}>
            {usdCents(split.defiUsd)}
          </T>
          {known.length ? (
            <T w="m" style={{ fontSize: 12.5, color: TONE[earnedTone(earned)] }}>
              {signedUsd(earned)}
            </T>
          ) : null}
        </View>
      ) : null}
      <Icon name="next" size={14} color={C.text3} weight="bold" />
    </Pressable>
  )
}
