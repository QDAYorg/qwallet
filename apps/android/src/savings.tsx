// «Savings» on Android: the line at the top of the DeFi tab and its screen. Money of any network goes under the best
// safe yield with «Deposit» and comes back with «Withdraw»; the core picks the place (core/savings). Labels only: no
// explanations, and nothing is ever offered on its own (no prompts on opening the app).
import { useEffect, useState } from 'react'
import { ActivityIndicator, Image, Pressable, TextInput, View } from 'react-native'
import { formatUnits } from '@qwallet/core/sol/tx'
import { savingsCoinOf, VENUES, type SavingsCoin, type SavingsRequest, type SavingsRow, type SavingsView } from '@qwallet/core/savings/catalog'
import { usdCents } from '@qwallet/core/defi'
import { vc } from './cache'
import { Updating, useCachedView } from './cached-view'
import { Dim, Page, Row, amt, errText } from './parts'
import { loadSavings, prepareSavings, savingsMaxOf, savingsOwner, savingsRefusal, waitSavings } from './savings-flow'
import { Btn, C, F, Icon, Note, T, TokenIcon, st } from './ui'
import type { Asset, Preview, Store } from './wallet'

const pct = (x?: number) => (x === undefined ? '' : `${(x * 100).toFixed(x < 0.1 ? 2 : 1)}%`)
const perDay = (usd: number) => (usd >= 0.01 ? `≈ ${usdCents(usd)} a day` : usd > 0 ? '≈ <$0.01 a day' : '')
const iconOf = (c: { family: string; chainId?: number }) => (c.family === 'solana' ? { chain: 'solana' } : { chain: 'evm', chainId: c.chainId })

/** A protocol's logo, small, beside its name. */
function Venue({ venue, apy }: { venue: keyof typeof VENUES; apy?: number }) {
  const [bad, setBad] = useState(false)
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      {!bad ? <Image source={{ uri: VENUES[venue].logo }} style={{ width: 14, height: 14, borderRadius: 7 }} onError={() => setBad(true)} /> : null}
      <Dim>{[pct(apy), VENUES[venue].name].filter(Boolean).join(' · ')}</Dim>
    </View>
  )
}

/** The line on the DeFi tab: what is in savings and about how much it earns a day. */
export function SavingsEntry({ s, open }: { s: Store; open: () => void }) {
  const owner = savingsOwner(s)
  const [v, setV] = useState<SavingsView | null>(null)
  useEffect(() => {
    if (!owner) return
    let live = true
    let got = false
    void vc.read<SavingsView>('savings', owner, 0).then((c) => live && !got && c && setV(c.v), () => undefined)
    loadSavings(s).then(
      (x) => {
        void vc.write('savings', owner, x)
        got = true
        if (live) setV(x)
      },
      () => undefined
    )
    return () => void (live = false)
  }, [owner?.id])
  if (!owner) return null
  return (
    <Row first onPress={open}>
      <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="lock" size={18} color={C.text} />
      </View>
      <View style={{ flex: 1 }}>
        <T w="s">Savings</T>
        <Dim>{v && v.total > 0 ? perDay(v.perDay) || `${v.rows.length} ${v.rows.length === 1 ? 'position' : 'positions'}` : 'Earn interest'}</Dim>
      </View>
      {v && v.total > 0 ? <T w="s">{usdCents(v.total)}</T> : null}
      <Icon name="next" size={16} color={C.text3} />
    </Row>
  )
}

type Step = null | { kind: 'deposit' } | { kind: 'withdraw' } | { kind: 'amount'; req: Omit<SavingsRequest, 'amount'>; symbol: string; max: string; chain: { family: string; chainId?: number }; apy?: number }

/** The savings screen; `after` is a step that waits for the previous one (the app hands it back after Confirm). */
export function SavingsScreen({ s, assets, back, onPreview, after, clearAfter }: { s: Store; assets: Asset[]; back: () => void; onPreview: (p: Preview, next?: SavingsRequest) => void; after?: { id: string; next: SavingsRequest } | null; clearAfter: () => void }) {
  const c = useCachedView<SavingsView>('savings', savingsOwner(s), () => loadSavings(s))
  const v = c.v
  const [step, setStep] = useState<Step>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [waiting, setWaiting] = useState('')
  const signs = !!(s.sol && !savingsRefusal(s, 'solana')) || !!(s.evm && !savingsRefusal(s, 'evm'))
  const go = async (req: SavingsRequest) => {
    setBusy(true)
    setErr('')
    try {
      const r = await prepareSavings(s, req)
      setStep(null)
      onPreview(r.preview, r.next)
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  // the previous step was confirmed: wait for it, then the next preview
  useEffect(() => {
    if (!after) return
    const job = after
    clearAfter()
    setWaiting('Waiting for confirmation…')
    waitSavings(job.id)
      .then(async (x) => {
        if (x === 'none') return
        if (x !== 'confirmed') throw new Error('The step failed on the network')
        setWaiting('Next step…')
        await go(job.next)
      })
      .catch((e) => setErr(errText(e)))
      .finally(() => (setWaiting(''), c.reload()))
  }, [after])

  if (!s.settings.mainnet)
    return (
      <Page title="Savings" back={back}>
        <Dim>Mainnet only.</Dim>
      </Page>
    )
  if (step?.kind === 'deposit') return <PickCoin s={s} v={v} assets={assets} back={() => (setStep(null), setErr(''))} pick={(coin, a, max) => setStep({ kind: 'amount', req: { op: 'deposit', coin: coin.key, venue: v!.offers[coin.key].venue }, symbol: coin.symbol, max, chain: coin, apy: v!.offers[coin.key].apy })} />
  if (step?.kind === 'withdraw') return <PickRow v={v} back={() => (setStep(null), setErr(''))} pick={(r) => setStep({ kind: 'amount', req: { op: 'withdraw', coin: r.coin, venue: r.venue }, symbol: r.unit.symbol, max: r.unit.max, chain: r })} />
  if (step?.kind === 'amount') return <AmountPage title={step.req.op === 'deposit' ? 'Deposit' : 'Withdraw'} symbol={step.symbol} max={step.max} chain={step.chain} venue={step.req.venue} apy={step.apy} busy={busy} err={err} back={() => (setStep(step.req.op === 'deposit' ? { kind: 'deposit' } : { kind: 'withdraw' }), setErr(''))} go={(amount) => go({ ...step.req, amount })} />

  return (
    <Page
      title="Savings"
      back={back}
      footer={
        signs ? (
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Btn primary icon="plus" title="Deposit" disabled={!v || busy || !!waiting} onPress={() => (setErr(''), setStep({ kind: 'deposit' }))} />
            </View>
            <View style={{ flex: 1 }}>
              <Btn icon="receive" title="Withdraw" disabled={!v?.rows.length || busy || !!waiting} onPress={() => (setErr(''), setStep({ kind: 'withdraw' }))} />
            </View>
          </View>
        ) : undefined
      }
    >
      <View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Dim>In savings</Dim>
          <Updating on={!!v && c.updating} />
        </View>
        <T w="dot" style={{ fontSize: 32, letterSpacing: -1.4 }}>
          {v ? usdCents(v.total) : '…'}
        </T>
        {v && v.perDay > 0 ? <T style={{ color: C.pos, fontSize: 13.5 }}>{perDay(v.perDay)}</T> : null}
      </View>
      {waiting ? <Note text={waiting} /> : null}
      {err || c.error ? <Note level="block" text={err || c.error} /> : null}
      {!v && !c.error ? <ActivityIndicator color={C.text2} style={{ paddingVertical: 20 }} /> : null}
      {v && !v.rows.length ? <Dim>Nothing here yet.</Dim> : null}
      <View>
        {(v?.rows || []).map((r, i) => (
          <Row key={r.id} first={i === 0}>
            <TokenIcon symbol={r.symbol} {...iconOf(r)} size={38} />
            <View style={{ flex: 1, gap: 2 }}>
              <T w="s" numberOfLines={1}>
                {r.symbol} <T style={{ color: C.text3, fontSize: 13 }}>{r.network}</T>
              </T>
              <Venue venue={r.venue} apy={r.apy} />
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <T w="s">{amt(r.amount)}</T>
              <Dim>{usdCents(r.usd)}</Dim>
            </View>
          </Row>
        ))}
      </View>
      {v?.failed.length ? <Dim>No reply from: {v.failed.join(', ')}</Dim> : null}
    </Page>
  )
}

/** «Deposit»: the wallet's coins that can go in, each with where it would go and the yield. */
function PickCoin({ s, v, assets, back, pick }: { s: Store; v: SavingsView | null; assets: Asset[]; back: () => void; pick: (c: SavingsCoin, a: Asset, max: string) => void }) {
  const [err, setErr] = useState('')
  const list = assets
    .map((a) => ({ a, coin: savingsCoinOf(a) }))
    .filter((x): x is { a: Asset; coin: SavingsCoin } => !!x.coin && Number(x.a.ui) > 0 && !!v?.offers[x.coin.key] && !((v.offers[x.coin.key].apy ?? 1) < 0.001) && !savingsRefusal(s, x.coin.family))
    .sort((x, y) => (y.a.usd || 0) - (x.a.usd || 0))
  const choose = async (x: { a: Asset; coin: SavingsCoin }) => {
    try {
      const raw = await savingsMaxOf(x.coin.key, BigInt(x.a.amount))
      pick(x.coin, x.a, formatUnits(raw, x.coin.decimals))
    } catch (e) {
      setErr(errText(e))
    }
  }
  return (
    <Page title="Deposit" back={back}>
      {!list.length ? <Dim>No suitable coins.</Dim> : null}
      {err ? <Note level="block" text={err} /> : null}
      <View>
        {list.map((x, i) => (
          <Row key={x.coin.key} first={i === 0} onPress={() => void choose(x)}>
            <TokenIcon symbol={x.coin.symbol} icon={x.a.icon} {...iconOf(x.coin)} size={38} />
            <View style={{ flex: 1, gap: 2 }}>
              <T w="s" numberOfLines={1}>
                {x.coin.symbol} <T style={{ color: C.text3, fontSize: 13 }}>{x.coin.network}</T>
              </T>
              <Venue venue={v!.offers[x.coin.key].venue} apy={v!.offers[x.coin.key].apy} />
            </View>
            <T w="s">{amt(x.a.ui)}</T>
          </Row>
        ))}
      </View>
    </Page>
  )
}

/** «Withdraw»: what is in savings. */
function PickRow({ v, back, pick }: { v: SavingsView | null; back: () => void; pick: (r: SavingsRow) => void }) {
  return (
    <Page title="Withdraw" back={back}>
      <View>
        {(v?.rows || []).map((r, i) => (
          <Row key={r.id} first={i === 0} onPress={() => pick(r)}>
            <TokenIcon symbol={r.symbol} {...iconOf(r)} size={38} />
            <View style={{ flex: 1, gap: 2 }}>
              <T w="s" numberOfLines={1}>
                {r.symbol} <T style={{ color: C.text3, fontSize: 13 }}>{r.network}</T>
              </T>
              <Venue venue={r.venue} apy={r.apy} />
            </View>
            <T w="s">{amt(r.unit.max)}</T>
          </Row>
        ))}
      </View>
    </Page>
  )
}

function AmountPage({ title, symbol, max, chain, venue, apy, busy, err, back, go }: { title: string; symbol: string; max: string; chain: { family: string; chainId?: number }; venue: keyof typeof VENUES; apy?: number; busy: boolean; err: string; back: () => void; go: (amount: string) => void }) {
  const [amount, setAmount] = useState('')
  const [all, setAll] = useState(false)
  const over = !!amount && Number(amount) > Number(max)
  const set = (x: string) => (setAll(false), setAmount(x.replace(',', '.').replace(/[^\d.]/g, '')))
  return (
    <Page title={title} back={back} footer={<Btn primary title={busy ? 'Checking…' : !amount ? 'Enter an amount' : over ? 'More than you have' : 'Continue'} disabled={busy || !(Number(amount) > 0) || over} onPress={() => go(all && title === 'Withdraw' ? 'max' : amount)} />}>
      <View style={[st.well, { paddingVertical: 14, gap: 6, borderRadius: 20 }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 }}>
          <TextInput value={amount} onChangeText={set} placeholder="0" placeholderTextColor={C.text3} keyboardType="decimal-pad" selectionColor="rgba(215,25,33,0.35)" cursorColor={C.text} style={{ flex: 1, padding: 0, fontSize: 32, letterSpacing: -1, color: C.text, fontFamily: F.dot }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 7, paddingHorizontal: 12, borderRadius: 22, backgroundColor: C.raise2 }}>
            <TokenIcon symbol={symbol} {...iconOf(chain)} size={20} badge={false} />
            <T w="s">{symbol}</T>
          </View>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <Venue venue={venue} apy={apy} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Dim>{`${amt(max)} ${symbol}`}</Dim>
            {Number(max) > 0 ? (
              <Pressable hitSlop={10} onPress={() => (setAmount(max), setAll(true))}>
                <T w="s" style={{ fontSize: 13 }}>
                  Max
                </T>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
      {err ? <Note level="block" text={err} /> : null}
    </Page>
  )
}

