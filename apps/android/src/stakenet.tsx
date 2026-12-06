// Staking in Ethereum (Lido), BNB Chain, Tron and TON on Android: one screen for all four in the look of the SOL one
// (staking.tsx). The core says what each network shows and which operations it has (stake/view.ts); stakenet-flow.ts turns
// an operation into the usual preview, which Confirm signs with the fingerprint. Two-step operations wait for the
// first transaction to land and then open the second preview.
import { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Image, Pressable, TextInput, View } from 'react-native'
import { openInApp } from './links'
import { STAKE_NET_INFO, stakeNetsOf, type NetStake, type StakeActionView, type StakeFormView, type StakeIcon, type StakePositionView, type StakeRequest, type StakeView, type ValidatorView } from '@qwallet/core/stake/view'
import { netOwner } from '@qwallet/core/viewcache'
import { activeRow, type Preview, type Store } from './wallet'
import { prepareNetStake, stakeNetValidators, stakeNetView, stakeOwner, stakeSummaryOf, stakeWallet, waitNetStake } from './stakenet-flow'
import { vc } from './cache'
import { Updating, useCachedView } from './cached-view'
import { Btn, C, F, Icon, Input, Note, TokenIcon, T, st, type IconName } from './ui'
import { Dim, Muted, Page, Row, amt, errText } from './parts'

const ICON: Record<StakeIcon, IconName> = { x: 'x', receive: 'receive', plus: 'plus', check: 'check', refresh: 'refresh', swap: 'swap' }
const TONE = { pos: C.pos, warn: C.warn, dim: C.text3 }
const pctText = (x?: number) => (x === undefined ? '' : `≈ ${(x * 100).toFixed(1)}%`)
const chainIdOf = (net: NetStake, mainnet: boolean) => (net === 'eth' ? 1 : net === 'bnb' ? (mainnet ? 56 : 97) : undefined)

/** A validator's or protocol's logo; its first letter while there is none or it does not load. */
function Letter({ text, image }: { text: string; image?: string }) {
  const [bad, setBad] = useState(false)
  useEffect(() => setBad(false), [image])
  return (
    <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      {image && !bad ? (
        <Image source={{ uri: image }} style={{ width: 38, height: 38 }} onError={() => setBad(true)} />
      ) : (
        <T w="s" style={{ color: C.text2, fontSize: 14 }}>
          {text.slice(0, 1).toUpperCase()}
        </T>
      )}
    </View>
  )
}

/**
 * The network screen. `onPreview` hands a preview to the app's Confirm; `pending` is the step that waits for the
 * previous one (the app gives it back here after Confirm is done).
 */
export function StakeNetScreen({ s, net, back, onPreview, after, clearAfter }: { s: Store; net: NetStake; back: () => void; onPreview: (p: Preview, next?: StakeRequest) => void; after?: { id: string; next: StakeRequest } | null; clearAfter: () => void }) {
  // the screen from last time at once; its forms and buttons wait for the network's view (amounts, max)
  const c = useCachedView<StakeView>(`stake:${net}`, stakeOwner(s, net), () => stakeNetView(s, net))
  const v = c.v
  const fresh = c.fresh
  const [actErr, setErr] = useState('')
  const err = actErr || c.error
  const [open, setOpen] = useState<string | null>(null)
  const [form, setForm] = useState<StakeFormView | null>(null)
  const [ask, setAsk] = useState<StakeActionView | null>(null)
  const [busy, setBusy] = useState('')
  const [waiting, setWaiting] = useState('')
  const ro = !stakeNetsOf(stakeWallet(s)).find((x) => x.net === net)?.canSign
  const load = () => (setErr(''), c.reload())
  const run = async (key: string, req: StakeRequest) => {
    setBusy(key)
    setErr('')
    try {
      const r = await prepareNetStake(s, req)
      setForm(null)
      setAsk(null)
      onPreview(r.preview, r.next)
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy('')
    }
  }
  // the first step of a two-step operation was confirmed: wait for it, then the second preview
  useEffect(() => {
    if (!after) return
    const job = after
    clearAfter()
    setWaiting('Waiting for the network to confirm the first step…')
    waitNetStake(job.id)
      .then(async (stt) => {
        if (stt === 'none') return // the first preview was closed without signing
        if (stt === 'failed') throw new Error('The first step failed on the network: the second has not started')
        setWaiting('Preparing the second step…')
        await run('next', job.next)
      })
      .catch((e) => setErr(errText(e)))
      .finally(() => (setWaiting(''), load()))
  }, [after])
  if (form) return <StakeForm s={s} net={net} f={form} busy={!!busy} err={err} back={() => (setForm(null), setErr(''))} go={(args) => run('form', { net, op: form.op, args })} />
  if (ask) return <AmountPage a={ask} busy={!!busy} err={err} back={() => (setAsk(null), setErr(''))} go={(amount) => run('ask', { net, op: ask.op, args: { ...ask.args, amount } })} />
  const symbol = v?.symbol || STAKE_NET_INFO[net].symbol(s.settings.mainnet)
  const act = (p: StakePositionView, a: StakeActionView) => (a.amount ? setAsk(a) : void run(p.id + a.op, { net, op: a.op, args: a.args }))
  return (
    <Page
      title={v?.title || STAKE_NET_INFO[net].title}
      back={back}
      footer={
        ro || !v || v.mainnetOnly || !v.forms.length ? undefined : (
          <View style={{ flexDirection: 'row', gap: 10 }}>
            {v.forms.map((f, i) => (
              <View key={f.op} style={{ flex: 1 }}>
                <Btn primary={i === 0} icon={i === 0 ? 'plus' : undefined} title={f.title} disabled={!fresh} onPress={() => setForm(f)} />
              </View>
            ))}
          </View>
        )
      }
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 12 }}>
        <TokenIcon symbol={symbol} chain={STAKE_NET_INFO[net].family} chainId={chainIdOf(net, s.settings.mainnet)} size={36} badge={false} />
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Dim>Staked</Dim>
            <Updating on={!!v && c.updating} />
          </View>
          <T w="dot" style={{ fontSize: 30, letterSpacing: -1.4 }}>
            {v ? `${amt(v.staked)} ${symbol}` : '…'}
          </T>
          {v?.sub ? <Dim>{v.sub}</Dim> : null}
        </View>
      </View>
      {ro ? <Note text={activeRow(s)?.kind === 'watch' ? 'Watch-only wallet: you can see the stake, but you cannot stake or withdraw from here.' : 'The key of this wallet signs on another network: you can see the stake, but you cannot manage it from here.'} /> : null}
      {err ? <Note level="block" text={err} /> : null}
      {waiting ? <Note text={waiting} /> : null}
      {v?.notes.map((n, i) => <Note key={i} level={n.level} text={n.message} />)}
      {v && !v.mainnetOnly && !v.positions.length ? <Muted>{v.empty}</Muted> : null}
      {!v && !err ? <ActivityIndicator color={C.text2} style={{ paddingVertical: 20 }} /> : null}
      <View>
        {(v?.positions || []).map((p, i) => (
          <View key={p.id}>
            <Row first={i === 0} onPress={() => setOpen(open === p.id ? null : p.id)}>
              <Letter text={p.title} image={p.image} />
              <View style={{ flex: 1 }}>
                <T w="s" numberOfLines={1}>
                  {p.title}
                </T>
                <T style={{ fontSize: 13, color: C.text3 }}>
                  {p.state ? (
                    <T w="s" style={{ fontSize: 13, color: TONE[p.state.tone] }}>
                      {p.state.text}
                    </T>
                  ) : null}
                  {p.state && p.meta ? ', ' : ''}
                  {p.meta || ''}
                </T>
              </View>
              <T w="s">{p.value}</T>
            </Row>
            {open === p.id ? (
              <View style={{ gap: 8, paddingLeft: 52, paddingBottom: 12 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {!ro ? p.actions.map((a) => <Btn key={a.op} small icon={ICON[a.icon]} title={busy === p.id + a.op ? 'Checking…' : a.label} disabled={!!busy || !fresh} onPress={() => act(p, a)} />) : null}
                  {p.link ? <Btn small icon="external" title="Explorer" onPress={() => openInApp(p.link)} /> : null}
                </View>
                {p.hints.map((h, j) => (
                  <Dim key={j}>{h}</Dim>
                ))}
              </View>
            ) : null}
          </View>
        ))}
      </View>
      {v?.explorer ? (
        <Pressable hitSlop={8} onPress={() => openInApp(v.explorer)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Icon name="external" size={14} color={C.text2} />
          <T w="s" style={{ fontSize: 13.5, color: C.text2 }}>
            Wallet in explorer
          </T>
        </Pressable>
      ) : null}
    </Page>
  )
}

function AmountBox({ symbol, amount, setAmount, max, left }: { symbol: string; amount: string; setAmount: (v: string) => void; max?: string; left: string }) {
  return (
    <View style={[st.well, { paddingVertical: 14, gap: 6, borderRadius: 20 }]}>
      <Dim>Amount</Dim>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 }}>
        <TextInput value={amount} onChangeText={(x) => setAmount(x.replace(',', '.').replace(/[^\d.]/g, ''))} placeholder="0" placeholderTextColor={C.text3} keyboardType="decimal-pad" selectionColor="rgba(215,25,33,0.35)" cursorColor={C.text} style={{ flex: 1, padding: 0, fontSize: 32, letterSpacing: -1, color: C.text, fontFamily: F.dot }} />
        <View style={{ paddingVertical: 7, paddingHorizontal: 14, borderRadius: 22, backgroundColor: C.raise2 }}>
          <T w="s">{symbol}</T>
        </View>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <Dim>{left}</Dim>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          {max !== undefined ? <Dim>{`${amt(max)} ${symbol}`}</Dim> : null}
          {max !== undefined && Number(max) > 0 ? (
            <Pressable hitSlop={10} onPress={() => setAmount(max)}>
              <T w="s" style={{ fontSize: 13 }}>
                Max
              </T>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  )
}

function AmountPage({ a, busy, err, back, go }: { a: StakeActionView; busy: boolean; err: string; back: () => void; go: (amount: string) => void }) {
  const q = a.amount!
  const [amount, setAmount] = useState('')
  const over = !!amount && Number(amount) > Number(q.max)
  const under = !!amount && q.min !== undefined && Number(amount) < Number(q.min)
  return (
    <Page title={q.title} back={back} footer={<Btn primary title={busy ? 'Checking…' : !amount ? 'Enter an amount' : over ? 'More than you have' : under ? `Minimum ${q.min} ${q.symbol}` : q.button} disabled={busy || !(Number(amount) > 0) || over || under} onPress={() => go(amount)} />}>
      <AmountBox symbol={q.symbol} amount={amount} setAmount={setAmount} max={q.max} left={q.min ? `Minimum ${q.min} ${q.symbol}` : ''} />
      {q.hints.map((h, i) => (
        <Dim key={i}>{h}</Dim>
      ))}
      {err ? <Note level="block" text={err} /> : null}
    </Page>
  )
}

function StakeForm({ s, net, f, busy, err, back, go }: { s: Store; net: NetStake; f: StakeFormView; busy: boolean; err: string; back: () => void; go: (args: Record<string, string>) => void }) {
  const [amount, setAmount] = useState('')
  const [choice, setChoice] = useState(f.choice?.value || '')
  const [vid, setVid] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [list, setList] = useState<ValidatorView[] | null>(null)
  // the stored list is shown and picked from at once; the button waits for the network's, as before
  const [listFresh, setListFresh] = useState(false)
  const [listErr, setListErr] = useState('')
  useEffect(() => {
    if (!f.validators) return
    let live = true
    let got = false
    const owner = netOwner(s.settings.mainnet)
    void vc.read<ValidatorView[]>(`validators:${net}`, owner, 0).then((c) => live && !got && c && setList(c.v), () => undefined)
    stakeNetValidators(s, net).then(
      (r) => {
        void vc.write(`validators:${net}`, owner, r)
        if (!live) return
        got = true
        setList(r)
        setListFresh(true)
      },
      (e) => live && setListErr(errText(e))
    )
    return () => void (live = false)
  }, [net, f.validators])
  const chosen = list?.find((x) => x.id === (vid ?? list?.find((y) => y.pick)?.id ?? list?.[0]?.id))
  if (picking && list) return <ValidatorList title={f.validatorLabel || 'Validator'} list={list} current={chosen?.id} back={() => setPicking(false)} pick={(id) => (setVid(id), setPicking(false))} />
  const over = !f.noAmount && !!amount && f.max !== undefined && Number(amount) > Number(f.max)
  const under = !f.noAmount && !!amount && f.min !== undefined && Number(amount) < Number(f.min)
  const waitList = !!f.validators && !listFresh
  const ready = (f.noAmount || (Number(amount) > 0 && !over && !under)) && (!f.validators || !!chosen) && !waitList
  const args: Record<string, string> = { ...(f.noAmount ? {} : { amount }), ...(f.choice ? { [f.choice.key]: choice } : {}), ...(f.validators && chosen ? { validator: chosen.id, validatorName: chosen.name } : {}) }
  const hint = f.choice?.options.find((o) => o.value === choice)?.hint
  return (
    <Page title={f.title} back={back} footer={<Btn primary title={busy ? 'Checking…' : !f.noAmount && !amount ? 'Enter an amount' : over ? 'More than you have' : under ? `Minimum ${f.min} ${f.symbol}` : waitList && !listErr ? 'Updating the list…' : f.button} disabled={busy || !ready} onPress={() => go(args)} />}>
      {!f.noAmount ? <AmountBox symbol={f.symbol} amount={amount} setAmount={setAmount} max={f.max} left={f.min ? `Minimum ${f.min} ${f.symbol}` : f.balance !== undefined ? `In wallet ${amt(f.balance)}` : ''} /> : null}
      {f.choice ? (
        <View style={{ gap: 8 }}>
          <Dim>{f.choice.label}</Dim>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {f.choice.options.map((o) => (
              <Pressable key={o.value} onPress={() => setChoice(o.value)} style={{ flex: 1, alignItems: 'center', paddingVertical: 10, paddingHorizontal: 10, borderRadius: 12, backgroundColor: choice === o.value ? C.raise2 : 'transparent', borderWidth: 1, borderColor: choice === o.value ? C.line2 : C.line }}>
                <T w="s" numberOfLines={1} adjustsFontSizeToFit style={{ color: choice === o.value ? C.text : C.text3, fontSize: 14 }}>
                  {o.label}
                </T>
              </Pressable>
            ))}
          </View>
          {hint ? <Dim>{hint}</Dim> : null}
        </View>
      ) : null}
      {f.validators ? (
        <>
          <Dim>{f.validatorLabel || 'Validator'}</Dim>
          {chosen ? (
            <Row first onPress={() => setPicking(true)}>
              <Letter text={chosen.name} image={chosen.image} />
              <View style={{ flex: 1 }}>
                <T w="s" numberOfLines={1}>
                  {chosen.name}
                </T>
                <Dim>{[chosen.commission !== undefined ? `Fee ${chosen.commission}%` : '', chosen.apr !== undefined ? `${pctText(chosen.apr)} a year` : '', chosen.pick ? 'picked for quality' : ''].filter(Boolean).join(', ')}</Dim>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <T w="s" style={{ color: C.text2, fontSize: 13.5 }}>
                  Change
                </T>
                <Icon name="next" size={13} color={C.text2} weight="bold" />
              </View>
            </Row>
          ) : (
            <Dim>{listErr || 'Loading validators…'}</Dim>
          )}
        </>
      ) : null}
      {f.hints.map((h, i) => (
        <Dim key={i}>{h}</Dim>
      ))}
      {!s.settings.mainnet ? <Note text="Test network: the rewards and coins are not real." /> : null}
      {err ? <Note level="block" text={err} /> : null}
    </Page>
  )
}

function ValidatorList({ title, list, current, back, pick }: { title: string; list: ValidatorView[]; current?: string; back: () => void; pick: (id: string) => void }) {
  const [q, setQ] = useState('')
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    return (t ? list.filter((v) => v.id.toLowerCase().startsWith(t) || v.name.toLowerCase().includes(t)) : list).slice(0, 60)
  }, [list, q])
  return (
    <Page title={title} back={back}>
      <Input placeholder="Name or address" value={q} onChangeText={setQ} />
      <View>
        {shown.map((v, i) => (
          <Row key={v.id} first={i === 0} onPress={() => pick(v.id)}>
            <Letter text={v.name} image={v.image} />
            <View style={{ flex: 1 }}>
              <T w="s" numberOfLines={1}>
                {v.name}
                {v.pick ? <T style={{ fontSize: 12, color: C.text2 }}>{'  best pick'}</T> : null}
              </T>
              <Dim>{[v.commission !== undefined ? `Fee ${v.commission}%` : '', v.apr !== undefined ? pctText(v.apr) : '', v.stake || '', v.meta || ''].filter(Boolean).join(', ')}</Dim>
            </View>
            {v.id === current ? <Icon name="check" size={18} color={C.text} weight="bold" /> : null}
          </Row>
        ))}
        {!shown.length ? <Muted>Nothing found.</Muted> : null}
      </View>
    </Page>
  )
}

/** The other networks under «Staking» on the DeFi tab (SOL keeps its own line above). */
/** The DeFi tab's single «Staking» line: SOL, ETH, BNB, TRX, TON behind one tap (like «Savings»). */
export function StakeHubEntry({ s, open }: { s: Store; open: () => void }) {
  const nets = stakeNetsOf(stakeWallet(s)).map((x) => (x.net === 'sol' ? 'SOL' : STAKE_NET_INFO[x.net as NetStake].symbol(s.settings.mainnet)))
  if (!nets.length) return null
  return (
    <Row onPress={open}>
      <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="layers" size={18} color={C.text} />
      </View>
      <View style={{ flex: 1 }}>
        <T w="s">Staking</T>
        <Dim>{nets.join(', ')}</Dim>
      </View>
      <Icon name="next" size={16} color={C.text3} />
    </Row>
  )
}

export function StakeNetEntries({ s, open }: { s: Store; open: (net: NetStake) => void }) {
  const nets = stakeNetsOf(stakeWallet(s)).filter((x) => x.net !== 'sol').map((x) => x.net as NetStake)
  const [sum, setSum] = useState<Record<string, { staked: string; sub?: string; mainnetOnly?: boolean }>>({})
  const key = nets.join(',')
  const owners = nets.map((n) => stakeOwner(s, n)?.id).join(',')
  useEffect(() => {
    let live = true
    setSum({})
    // each line from the stored screen at once, then from the network; the screen opens with what was read here
    for (const net of nets) {
      const owner = stakeOwner(s, net)
      let got = false
      if (owner) void vc.read<StakeView>(`stake:${net}`, owner, 0).then((c) => live && !got && c && setSum((x) => ({ ...x, [net]: stakeSummaryOf(c.v) })), () => undefined)
      stakeNetView(s, net).then(
        (v) => {
          if (owner) void vc.write(`stake:${net}`, owner, v)
          if (!live) return
          got = true
          setSum((x) => ({ ...x, [net]: stakeSummaryOf(v) }))
        },
        () => undefined
      )
    }
    return () => void (live = false)
  }, [s.settings.mainnet, key, owners])
  if (!nets.length) return null
  return (
    <View>
      {nets.map((net, i) => {
        const info = STAKE_NET_INFO[net]
        const symbol = info.symbol(s.settings.mainnet)
        const r = sum[net]
        return (
          <Row key={net} first={i === 0 && !s.sol} onPress={() => open(net)}>
            <TokenIcon symbol={symbol} chain={info.family} chainId={chainIdOf(net, s.settings.mainnet)} size={38} badge={false} />
            <View style={{ flex: 1 }}>
              <T w="s">{info.title}</T>
              <Dim>{r?.mainnetOnly ? 'Mainnet only' : r && Number(r.staked) > 0 ? `Staked ${amt(r.staked)} ${symbol}${r.sub ? `, ${r.sub}` : ''}` : r?.sub || info.how}</Dim>
            </View>
            <Icon name="next" size={16} color={C.text3} />
          </Row>
        )
      })}
    </View>
  )
}
