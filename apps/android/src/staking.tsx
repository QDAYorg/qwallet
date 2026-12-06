// Native SOL staking screens on Android: the active wallet's stake accounts (validator, amount, state), staking with a
// validator from the list (a solid low-commission one by default), unstake and withdraw. Logic: stake.ts.
import { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Image, Pressable, TextInput, View } from 'react-native'
import { openInApp } from './links'
import { formatUnits, parseUnits, pickValidator, type StakeAccount, type Validator } from '@qwallet/core'
import { cacheOwner, netOwner } from '@qwallet/core/viewcache'
import { activeRow, type Preview, type Store } from './wallet'
import { prepareStake, stakeOverview, stakeValidators, type Overview } from './stake'
import { vc } from './cache'
import { Updating, useCachedView } from './cached-view'
import { Btn, C, F, Icon, Input, Note, TokenIcon, T, st } from './ui'
import { Dim, Muted, Page, Row, amt, errText, short } from './parts'

/* ---------------- screens ---------------- */
const STATE: Record<StakeAccount['state'], { t: string; c: string }> = {
  activating: { t: 'Activating', c: C.warn },
  active: { t: 'Active', c: C.pos },
  deactivating: { t: 'Unstaking', c: C.warn },
  inactive: { t: 'Not staked', c: C.text3 }
}
const pctText = (x?: number) => (x === undefined ? '' : `≈ ${(x * 100).toFixed(1)}%`)
const vName = (v: Validator | undefined, vote?: string) => v?.name || (vote ? short(vote) : 'No validator')
const sol = (l: bigint) => amt(formatUnits(l, 9))

function VLogo({ v, vote }: { v?: Validator; vote?: string }) {
  const [bad, setBad] = useState(false)
  return (
    <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      {v?.image && !bad ? (
        <Image source={{ uri: v.image }} style={{ width: 38, height: 38 }} onError={() => setBad(true)} />
      ) : (
        <T w="s" style={{ color: C.text2, fontSize: 14 }}>
          {(v?.name || vote || '?').slice(0, 1).toUpperCase()}
        </T>
      )}
    </View>
  )
}

type Vals = { list: Validator[]; pick?: string; /** from the node during this visit (the stored copy is not) */ fresh: boolean }
/** The stored list for names and the form at once, then the node's (stored again once Stakewiz names are in). */
function useValidators(s: Store) {
  const [v, setV] = useState<Vals | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let live = true
    let got = false
    const owner = netOwner(s.settings.mainnet)
    const keep = (r: { list: Validator[]; pending: boolean }) => void (!r.pending && vc.write('validators:sol', owner, r.list.map(({ website, ...x }) => x)))
    void vc.read<Validator[]>('validators:sol', owner, 0).then((c) => live && !got && c && setV({ list: c.v, pick: pickValidator(c.v)?.vote, fresh: false }), () => undefined)
    stakeValidators(s).then(
      (r) => {
        if (!live) return
        got = true
        setV({ list: r.list, pick: r.pick, fresh: true })
        keep(r)
        if (r.pending)
          stakeValidators(s, true).then(
            (x) => live && (setV({ list: x.list, pick: x.pick, fresh: true }), keep(x)),
            () => undefined
          )
      },
      (e) => live && setErr(errText(e))
    )
    return () => void (live = false)
  }, [s.settings.mainnet])
  return { v, err }
}

export function Staking({ s, back, onPreview }: { s: Store; back: () => void; onPreview: (p: Preview) => void }) {
  // the stake accounts from last time at once; the buttons and the form wait for the node's answer
  const ov = useCachedView<Overview>('stake:sol', s.sol ? cacheOwner([s.sol], s.settings.mainnet) : null, () => stakeOverview(s))
  const o = ov.v
  const [actErr, setErr] = useState('')
  const err = actErr || ov.error
  const [open, setOpen] = useState<string | null>(null)
  const [view, setView] = useState<'list' | 'stake'>('list')
  const [busy, setBusy] = useState('')
  const ro = activeRow(s)?.kind === 'watch'
  const vals = useValidators(s)
  const byVote = useMemo(() => new Map((vals.v?.list || []).map((x) => [x.vote, x])), [vals.v])
  if (view === 'stake') return <StakeForm s={s} o={ov.fresh ? o : null} vals={vals.v} listErr={vals.err} back={() => setView('list')} onPreview={onPreview} />
  const act = (kind: 'deactivate' | 'withdraw', a: StakeAccount) => {
    setBusy(a.address + kind)
    setErr('')
    prepareStake(s, { kind, stake: a.address }, a.voter ? byVote.get(a.voter)?.name : undefined)
      .then(onPreview, (e) => setErr(errText(e)))
      .finally(() => setBusy(''))
  }
  const staked = (o?.accounts || []).filter((a) => a.state === 'active' || a.state === 'activating').reduce((n, a) => n + a.lamports, 0n)
  return (
    <Page title="SOL staking" back={back} footer={ro ? undefined : <Btn primary icon="plus" title="Stake SOL" disabled={!ov.fresh} onPress={() => setView('stake')} />}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 12 }}>
        <TokenIcon symbol="SOL" chain="solana" size={36} badge={false} />
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Dim>Staked</Dim>
            <Updating on={!!o && ov.updating} />
          </View>
          <T w="dot" style={{ fontSize: 30, letterSpacing: -1.4 }}>
            {o ? `${sol(staked)} SOL` : '…'}
          </T>
        </View>
      </View>
      {ro ? <Note text="Watch-only wallet: you can see the stake, but you can't stake, unstake or withdraw SOL from here." /> : null}
      {err ? <Note level="block" text={err} /> : null}
      {o?.partial ? <Note text="This node doesn't let us search all stake accounts. You can see accounts created by this wallet, Solflare and the Solana CLI. To see all of them, set your own Solana RPC in settings." /> : null}
      {o && !o.accounts.length ? <Muted>Nothing staked yet. Staked SOL earns rewards every epoch (about 2 days), and you can unstake at any time.</Muted> : null}
      {!o && !err ? <ActivityIndicator color={C.text2} style={{ paddingVertical: 20 }} /> : null}
      <View>
        {(o?.accounts || []).map((a, i) => {
          const v = a.voter ? byVote.get(a.voter) : undefined
          const canDeactivate = !ro && a.staker === s.sol && (a.state === 'active' || a.state === 'activating')
          const canWithdraw = !ro && a.state === 'inactive' && !a.lockedUntil
          return (
            <View key={a.address}>
              <Row first={i === 0} onPress={() => setOpen(open === a.address ? null : a.address)}>
                <VLogo v={v} vote={a.voter} />
                <View style={{ flex: 1 }}>
                  <T w="s" numberOfLines={1}>
                    {vName(v, a.voter)}
                  </T>
                  <T style={{ fontSize: 13, color: C.text3 }}>
                    <T w="s" style={{ fontSize: 13, color: STATE[a.state].c }}>
                      {STATE[a.state].t}
                    </T>
                    {v ? `, fee ${v.commission}%` : ''}
                    {v?.apy !== undefined && a.state !== 'inactive' ? `, ${pctText(v.apy)}` : ''}
                  </T>
                </View>
                <T w="s">{sol(a.lamports)} SOL</T>
              </Row>
              {open === a.address ? (
                <View style={{ gap: 8, paddingLeft: 52, paddingBottom: 12 }}>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {canDeactivate ? <Btn small icon="x" title={busy === a.address + 'deactivate' ? 'Checking…' : 'Unstake'} disabled={!!busy || !ov.fresh} onPress={() => act('deactivate', a)} /> : null}
                    {canWithdraw ? <Btn small icon="receive" title={busy === a.address + 'withdraw' ? 'Checking…' : 'Withdraw'} disabled={!!busy || !ov.fresh} onPress={() => act('withdraw', a)} /> : null}
                    <Btn small icon="external" title="Explorer" onPress={() => openInApp(`https://explorer.solana.com/address/${a.address}${s.settings.mainnet ? '' : '?cluster=devnet'}`)} />
                  </View>
                  {a.state === 'deactivating' ? <Dim>You can withdraw after epoch {String(o?.epoch ?? '')} ends.</Dim> : null}
                  {a.staker !== s.sol ? <Dim>Another address manages this stake account: you can't unstake it from here.</Dim> : null}
                  {a.lockedUntil ? <Dim>This account is locked (lockup): you can't withdraw SOL yet.</Dim> : null}
                </View>
              ) : null}
            </View>
          )
        })}
      </View>
    </Page>
  )
}

/** `o` only from the node (balance, reserve and minimum decide the amount); the list may be the stored one until the node's comes. */
function StakeForm({ s, o, vals, listErr, back, onPreview }: { s: Store; o: Overview | null; vals: Vals | null; listErr: string; back: () => void; onPreview: (p: Preview) => void }) {
  const [amount, setAmount] = useState('')
  const [vote, setVote] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const chosen = vals?.list.find((x) => x.vote === (vote ?? vals.pick))
  const raw = (() => {
    try {
      return amount ? parseUnits(amount, 9) : 0n
    } catch {
      return -1n
    }
  })()
  // everything minus the stake account's reserve and a little for fees
  const max = o?.balance !== undefined ? o.balance - o.rent - 2_000_000n : undefined
  const tooSmall = raw > 0n && !!o && raw < o.minimum
  if (picking) return <ValidatorList vals={vals} current={chosen?.vote} back={() => setPicking(false)} pick={(v) => (setVote(v), setPicking(false))} />
  const go = async () => {
    if (!chosen) return
    setBusy(true)
    setError('')
    try {
      onPreview(await prepareStake(s, { kind: 'stake', vote: chosen.vote, amount: raw }, chosen.name))
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Page title="Stake SOL" back={back} footer={<Btn primary title={busy ? 'Checking…' : !amount ? 'Enter an amount' : raw < 0n ? 'The amount must be a number' : tooSmall ? `Minimum ${formatUnits(o!.minimum, 9)} SOL` : !o || !vals?.fresh ? 'Updating data…' : 'Continue'} disabled={busy || raw <= 0n || tooSmall || !chosen || !o || !vals?.fresh} onPress={go} />}>
      <View style={[st.well, { paddingVertical: 14, gap: 6, borderRadius: 20 }]}>
        <Dim>Amount</Dim>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 }}>
          <TextInput value={amount} onChangeText={(v) => setAmount(v.replace(',', '.'))} placeholder="0" placeholderTextColor={C.text3} keyboardType="decimal-pad" selectionColor="rgba(215,25,33,0.35)" cursorColor={C.text} style={{ flex: 1, padding: 0, fontSize: 32, letterSpacing: -1, color: C.text, fontFamily: F.dot }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5, paddingLeft: 5, paddingRight: 12, borderRadius: 22, backgroundColor: C.raise2 }}>
            <TokenIcon symbol="SOL" chain="solana" size={30} />
            <T w="s">SOL</T>
          </View>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <Dim>{o ? `Minimum ${formatUnits(o.minimum, 9)} SOL` : ''}</Dim>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            {o?.balance !== undefined ? <Dim>{sol(o.balance)} SOL</Dim> : null}
            {max !== undefined && max > 0n ? (
              <Pressable hitSlop={10} onPress={() => setAmount(formatUnits((max / 1000n) * 1000n, 9))}>
                <T w="s" style={{ fontSize: 13 }}>
                  Max
                </T>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
      <Dim>Validator</Dim>
      {chosen ? (
        <Row first onPress={() => setPicking(true)}>
          <VLogo v={chosen} vote={chosen.vote} />
          <View style={{ flex: 1 }}>
            <T w="s" numberOfLines={1}>
              {vName(chosen, chosen.vote)}
            </T>
            <Dim>
              Fee {chosen.commission}%{chosen.apy !== undefined ? `, ${pctText(chosen.apy)} a year` : ''}
              {chosen.vote === vals?.pick ? ', picked for quality' : ''}
            </Dim>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <T w="s" style={{ color: C.text2, fontSize: 13.5 }}>Change</T>
            <Icon name="next" size={13} color={C.text2} weight="bold" />
          </View>
        </Row>
      ) : (
        <Dim>{listErr || 'Loading validators…'}</Dim>
      )}
      {chosen && vals && vals.list.length > 1 ? <Dim>{vals.list.length} validators to choose from: tap to pick another one.</Dim> : null}
      {o ? <Dim>The stake account also holds a {formatUnits(o.rent, 9)} SOL reserve: you get it back when you withdraw the stake. Rewards start from the next epoch.</Dim> : null}
      {!s.settings.mainnet ? <Note text="Test network: the rewards and SOL are not real." /> : null}
      {error ? <Note level="block" text={error} /> : null}
    </Page>
  )
}

function ValidatorList({ vals, current, back, pick }: { vals: { list: Validator[]; pick?: string } | null; current?: string; back: () => void; pick: (vote: string) => void }) {
  const [q, setQ] = useState('')
  const list = useMemo(() => {
    const all = vals?.list || []
    const t = q.trim().toLowerCase()
    return (t ? all.filter((v) => v.vote.toLowerCase().startsWith(t) || (v.name || '').toLowerCase().includes(t)) : all.filter((v) => !v.superminority && v.commission <= 10)).slice(0, 60)
  }, [vals, q])
  return (
    <Page title="Validator" back={back}>
      <Input placeholder="Name or address" value={q} onChangeText={setQ} />
      {!q ? <Dim>Leaves out the largest validators (a third of all stake) and shows fees up to 10%. Search finds all of them.</Dim> : null}
      <View>
        {list.map((v, i) => (
          <Row key={v.vote} first={i === 0} onPress={() => pick(v.vote)}>
            <VLogo v={v} vote={v.vote} />
            <View style={{ flex: 1 }}>
              <T w="s" numberOfLines={1}>
                {vName(v, v.vote)}
                {v.vote === vals?.pick ? <T style={{ fontSize: 12, color: C.text2 }}>{'  best pick'}</T> : null}
              </T>
              <Dim>
                Fee {v.commission}%{v.apy !== undefined ? `, ${pctText(v.apy)}` : ''}, {Number(v.activatedStake / 1_000_000_000n).toLocaleString('en-US')} SOL
              </Dim>
            </View>
            {v.vote === current ? <Icon name="check" size={18} color={C.pos} weight="bold" /> : null}
          </Row>
        ))}
        {vals && !list.length ? <Muted>Nothing found.</Muted> : null}
      </View>
    </Page>
  )
}

/** The staking line at the top of the DeFi tab. */
export function StakeEntry({ s, open }: { s: Store; open: () => void }) {
  // the same stored overview as the screen: it opens with what this line loaded
  const ov = useCachedView<Overview>('stake:sol', s.sol ? cacheOwner([s.sol], s.settings.mainnet) : null, () => stakeOverview(s))
  const sum = ov.v ? { lamports: ov.v.accounts.filter((a) => a.state !== 'inactive').reduce((n, a) => n + a.lamports, 0n), n: ov.v.accounts.length } : null
  if (!s.sol) return null
  return (
    <Row first onPress={open}>
      <TokenIcon symbol="SOL" chain="solana" size={38} badge={false} />
      <View style={{ flex: 1 }}>
        <T w="s">SOL staking</T>
        <Dim>{sum && sum.n ? `Staked ${sol(sum.lamports)} SOL, accounts: ${sum.n}` : 'Native staking with a validator'}</Dim>
      </View>
      <Icon name="next" size={16} color={C.text3} />
    </Row>
  )
}
