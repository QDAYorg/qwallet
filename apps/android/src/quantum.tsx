// The Quantum tab: the post-quantum account of the active phrase wallet on Robinhood Chain Testnet.
// Setup (key, funds, first operation) runs under one fingerprint; every send asks for its own.
// The account's public part is kept in AsyncStorage, so opening the tab later needs no fingerprint.
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Clipboard from 'expo-clipboard'
import { useEffect, useState, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { pq } from '@qwallet/core'
import { Btn, C, Icon, Input, Note, Qr, T } from './ui'
import { openInApp } from './links'
import { withQuantumKeys, type Store } from './wallet'

interface QLog {
  t: number
  kind: 'publish' | 'fund' | 'create' | 'send'
  tx: string
  amount?: string
}
interface Saved {
  pub: pq.QTestPublic
  log: QLog[]
}
type StepState = 'wait' | 'run' | 'done' | 'fail'

const KEY = (i: number) => `quantum:v1:${i}`
const read = async (i: number): Promise<Saved | null> => JSON.parse((await AsyncStorage.getItem(KEY(i)).catch(() => null)) || 'null')
const save = (i: number, v: Saved) => AsyncStorage.setItem(KEY(i), JSON.stringify(v)).catch(() => undefined)
const LOG_NAME: Record<QLog['kind'], string> = { publish: 'ML-DSA key published', fund: 'Test ETH moved in', create: 'Account created', send: 'Sent' }
const when = (t: number) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
const amt = (v: string) => {
  const n = Number(v)
  return n === 0 ? '0' : n < 0.000001 ? '<0.000001' : String(+n.toFixed(6))
}
const errText = (e: unknown) => String((e as Error)?.message || e).split('\n')[0].slice(0, 220)
const view = (path: string) => void openInApp(`${pq.QTEST.explorer}/${path}`)

const Label = ({ children, color = C.text3 }: { children: string; color?: string }) => (
  <T w="mono" style={{ fontSize: 11, letterSpacing: 1, color, textTransform: 'uppercase' }}>
    {children}
  </T>
)
const Panel = ({ children, gap = 14 }: { children: ReactNode; gap?: number }) => (
  <View style={{ backgroundColor: C.bg, borderWidth: 1, borderColor: C.line, borderRadius: 22, padding: 16, gap }}>{children}</View>
)
const Link = ({ title, onPress }: { title: string; onPress: () => void }) => (
  <Pressable onPress={onPress} hitSlop={8}>
    <T w="s" style={{ fontSize: 14 }}>
      {title}
    </T>
  </Pressable>
)
function StepIcon({ s }: { s: StepState }) {
  return (
    <View style={{ width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: s === 'done' ? 'rgba(19,138,74,0.1)' : s === 'fail' ? C.negBg : C.raise }}>
      {s === 'done' ? <Icon name="check" size={15} color={C.pos} weight="bold" /> : s === 'run' ? <ActivityIndicator size="small" color={C.text} /> : s === 'fail' ? <Icon name="x" size={15} color={C.neg} weight="bold" /> : <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: C.text3 }} />}
    </View>
  )
}

export function QuantumTab({ s }: { s: Store }) {
  const idx = s.active ?? 0
  const regular = s.evm as `0x${string}` | undefined
  const [saved, setSaved] = useState<Saved | null | undefined>(undefined)
  const [o, setO] = useState<pq.QTestOverview | null>(null)
  const [err, setErr] = useState('')
  const [steps, setSteps] = useState<StepState[]>(['wait', 'wait', 'wait'])
  const [running, setRunning] = useState(false)
  const [copied, setCopied] = useState('')
  const [panel, setPanel] = useState<'none' | 'receive' | 'send'>('none')
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [sent, setSent] = useState('')
  const [sendErr, setSendErr] = useState('')

  const refresh = (sv: Saved | null) => {
    if (!sv || !regular) return
    pq.qtestOverviewOf(sv.pub, regular).then(
      (v) => (setO(v), setErr('')),
      (e) => setErr(errText(e))
    )
  }
  useEffect(() => {
    setO(null)
    setSaved(undefined)
    void read(idx).then((v) => (setSaved(v), refresh(v)))
  }, [idx, regular])

  const addLog = async (e: QLog) => {
    const cur = (await read(idx)) || saved
    if (!cur) return
    const next = { ...cur, log: [e, ...cur.log].slice(0, 30) }
    await save(idx, next)
    setSaved(next)
  }
  const copy = (k: string, v: string) => Clipboard.setStringAsync(v).then(() => (setCopied(k), setTimeout(() => setCopied(''), 1500)))

  /** First open: one fingerprint makes the keys and keeps the account's public part. */
  const open = () => {
    setErr('')
    setRunning(true)
    withQuantumKeys('Open the quantum account', async (q) => pq.qtestPublic(q))
      .then(async (pub) => {
        const v = { pub, log: (await read(idx))?.log || [] }
        await save(idx, v)
        setSaved(v)
        refresh(v)
      }, (e) => setErr(errText(e)))
      .finally(() => setRunning(false))
  }

  const setup = async () => {
    if (!o) return
    setErr('')
    setRunning(true)
    const st: StepState[] = [o.keyPublished ? 'done' : 'wait', Number(o.balance) > 0.001 ? 'done' : 'wait', 'wait']
    setSteps([...st])
    const logs: QLog[] = []
    try {
      await withQuantumKeys('Set up the quantum account', async (q, k) => {
        const eoa = Uint8Array.from(k.evm.key)
        try {
          const run = async (i: number, f: () => Promise<QLog | null>) => {
            if (st[i] === 'done') return
            st[i] = 'run'
            setSteps([...st])
            const l = await f()
            if (l) logs.push(l), await addLog(l)
            st[i] = 'done'
            setSteps([...st])
          }
          await run(0, async () => {
            const tx = await pq.qtestPublish(q, eoa)
            return tx ? { t: Date.now(), kind: 'publish', tx } : null
          })
          await run(1, async () => {
            const tx = await pq.qtestFund(q, eoa)
            return tx ? { t: Date.now(), kind: 'fund', tx, amount: '0.002' } : null
          })
          await run(2, async () => ({ t: Date.now(), kind: 'create', tx: (await pq.qtestActivate(q)).txHash }))
        } finally {
          eoa.fill(0)
        }
      })
    } catch (e) {
      const i = st.indexOf('run')
      if (i >= 0) st[i] = 'fail'
      setSteps([...st])
      setErr(errText(e))
    } finally {
      setRunning(false)
      refresh(saved ?? null)
    }
  }

  const send = async () => {
    setSendErr('')
    setSent('')
    setRunning(true)
    try {
      const a = amount.trim()
      const r = await withQuantumKeys('Send from the quantum account', (q) => pq.qtestSend(q, to.trim(), a))
      await addLog({ t: Date.now(), kind: 'send', tx: r.txHash, amount: a })
      setSent(r.txHash)
      setAmount('')
      refresh(saved ?? null)
    } catch (e) {
      setSendErr(errText(e))
    } finally {
      setRunning(false)
    }
  }

  const head = (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <T w="dot" style={{ fontSize: 34 }}>
          Quantum
        </T>
        <View style={{ borderWidth: 1, borderColor: C.line2, borderRadius: 99, paddingHorizontal: 9, paddingVertical: 3 }}>
          <Label color={C.warn}>Testnet</Label>
        </View>
      </View>
      <T style={{ color: C.text2, fontSize: 14.5, lineHeight: 21 }}>
        A test account on Robinhood Chain that needs two signatures for every transfer: the usual ECDSA one and ML-DSA-44, the post-quantum signature NIST published as FIPS 204. A quantum computer that breaks ECDSA still cannot move the money.
      </T>
    </View>
  )

  const how = (
    <View style={{ gap: 12 }}>
      <Label>How it works</Label>
      {[
        ['Two keys from your phrase.', 'An ECDSA key and an ML-DSA-44 key, both made from the same recovery words. Nothing new to write down.'],
        ['An account that checks both.', 'The money sits on a smart contract account (ERC-4337). It runs a transfer only if both signatures are valid.'],
        ['The key is published once.', 'The ML-DSA public key is large, so it goes on chain in one transaction and the account points at it.'],
        ['Why a testnet.', 'The contracts are not audited yet. Until they are, the account lives on the test network, with ETH that has no value.'],
      ].map(([b, t], i) => (
        <View key={b} style={{ flexDirection: 'row', gap: 10 }}>
          <T w="mono" style={{ color: C.text3, fontSize: 13, width: 16 }}>
            {i + 1}
          </T>
          <T style={{ flex: 1, color: C.text2, fontSize: 14, lineHeight: 20 }}>
            <T w="s" style={{ fontSize: 14 }}>
              {b}
            </T>{' '}
            {t}
          </T>
        </View>
      ))}
    </View>
  )

  if (!regular) return <View style={{ gap: 22, paddingTop: 6 }}>{head}<Note text="The quantum account needs a wallet made from a recovery phrase." /></View>

  if (saved === null)
    return (
      <View style={{ gap: 22, paddingTop: 6 }}>
        {head}
        <Panel>
          <Label>Quantum account</Label>
          <T style={{ color: C.text2, fontSize: 14, lineHeight: 20 }}>Your quantum keys come from your recovery phrase. One fingerprint makes them and shows the account address.</T>
          <Btn title={running ? 'Opening' : 'Open the quantum account'} primary icon="atom" disabled={running} onPress={open} />
          {err ? <Note level="warn" text={err} /> : null}
        </Panel>
        {how}
      </View>
    )

  if (!o)
    return (
      <View style={{ gap: 22, paddingTop: 6 }}>
        {head}
        {err ? <Note level="warn" text={err} /> : <ActivityIndicator color={C.text} />}
      </View>
    )

  const has = Number(o.regularBalance) > 0
  const setupSteps: { name: string; sub: string; state: StepState }[] = [
    { name: 'Publish the ML-DSA key', sub: 'An ordinary transaction from your wallet address, once', state: o.keyPublished ? 'done' : steps[0] },
    { name: 'Move 0.002 test ETH in', sub: 'The account pays its own gas', state: o.deployed || Number(o.balance) > 0.001 ? 'done' : steps[1] },
    { name: 'First operation, both signatures', sub: 'Creates the account on chain', state: o.deployed ? 'done' : steps[2] },
  ]
  const max = Math.max(0, Number(o.balance) - 0.0002)
  const log = saved?.log || []

  return (
    <View style={{ gap: 22, paddingTop: 6 }}>
      {head}
      <View style={{ backgroundColor: C.raise, borderWidth: 1, borderColor: C.line, borderRadius: 22, padding: 18, gap: 14 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Label>Quantum account</Label>
          <Label color={o.deployed ? C.pos : C.text3}>{o.deployed ? 'Active' : 'Not created yet'}</Label>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
          <T w="dot" style={{ fontSize: 38 }}>
            {amt(o.balance)}
          </T>
          <T w="mono" style={{ color: C.text3, fontSize: 14 }}>
            ETH
          </T>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
          <T w="mono" style={{ color: C.text2, fontSize: 13.5 }}>
            {short(o.account)}
          </T>
          <Pressable onPress={() => copy('acc', o.account)} hitSlop={8}>
            <Icon name={copied === 'acc' ? 'check' : 'copy'} size={16} />
          </Pressable>
          <Pressable onPress={() => view(`address/${o.account}`)} hitSlop={8}>
            <Icon name="external" size={16} />
          </Pressable>
        </View>
        {o.deployed ? (
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Btn title="Receive" icon="receive" primary={panel === 'receive'} onPress={() => setPanel(panel === 'receive' ? 'none' : 'receive')} />
            </View>
            <View style={{ flex: 1 }}>
              <Btn title="Send" icon="send" primary={panel === 'send'} onPress={() => (setPanel(panel === 'send' ? 'none' : 'send'), setSent(''), setTo((t) => t || regular))} />
            </View>
          </View>
        ) : null}
      </View>

      {panel === 'receive' && o.deployed ? (
        <Panel>
          <View style={{ alignItems: 'center' }}>
            <Qr text={o.account} size={200} />
          </View>
          <T w="mono" selectable style={{ fontSize: 13, textAlign: 'center', color: C.text2 }}>
            {o.account}
          </T>
          <Note text="Only test ETH on Robinhood Chain Testnet. Anything sent from another network is lost." />
        </Panel>
      ) : null}

      {panel === 'send' && o.deployed ? (
        <Panel>
          <Label>To</Label>
          <Input value={to} onChangeText={setTo} placeholder="0x…" />
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Label>Amount, ETH</Label>
            <Link title="Max" onPress={() => setAmount(max > 0 ? String(+max.toFixed(6)) : '0')} />
          </View>
          <Input value={amount} onChangeText={(v) => setAmount(v.replace(',', '.'))} placeholder="0.0001" keyboardType="decimal-pad" />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Icon name="shield" size={15} color={C.text3} />
            <T style={{ flex: 1, color: C.text3, fontSize: 13, lineHeight: 18 }}>Signed by ECDSA and ML-DSA-44. The account checks both on chain.</T>
          </View>
          <Btn title={running ? 'Signing and sending' : 'Send with two signatures'} icon="send" primary disabled={running || !to.trim() || !(Number(amount) > 0)} onPress={send} />
          {sendErr ? <Note level="warn" text={sendErr} /> : null}
          {sent ? (
            <View style={{ gap: 6 }}>
              <Note level="ok" text="Sent. Both signatures were checked on chain." />
              <Link title="See the transaction" onPress={() => view(`tx/${sent}`)} />
            </View>
          ) : null}
        </Panel>
      ) : null}

      {!o.deployed ? (
        <View style={{ gap: 12 }}>
          <Label>Set up</Label>
          <Panel gap={16}>
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <StepIcon s={has ? 'done' : 'wait'} />
              <View style={{ flex: 1, gap: 4 }}>
                <T style={{ fontSize: 15 }}>Test ETH on your wallet address</T>
                <T style={{ color: C.text3, fontSize: 13 }}>
                  <T w="mono" style={{ color: C.text3, fontSize: 12.5 }}>
                    {short(o.regular)}
                  </T>{' '}
                  holds {amt(o.regularBalance)} ETH
                </T>
                <View style={{ flexDirection: 'row', gap: 18, marginTop: 2 }}>
                  <Link title={copied === 'reg' ? 'Copied' : 'Copy address'} onPress={() => copy('reg', o.regular)} />
                  <Link title="Faucet" onPress={() => void openInApp(pq.QTEST.faucet)} />
                </View>
              </View>
            </View>
            {setupSteps.map((x) => (
              <View key={x.name} style={{ flexDirection: 'row', gap: 12 }}>
                <StepIcon s={x.state} />
                <View style={{ flex: 1, gap: 4 }}>
                  <T style={{ fontSize: 15 }}>{x.name}</T>
                  <T style={{ color: C.text3, fontSize: 13 }}>{x.sub}</T>
                </View>
              </View>
            ))}
            <Btn title={running ? 'Setting up' : 'Set up the account'} icon="shield" primary disabled={running || !o.canSetup} onPress={setup} />
            {!o.canSetup && !running ? <Note text="Get test ETH from the faucet to your wallet address, then come back. About 0.003 ETH is enough." /> : null}
            {err ? <Note level="warn" text={err} /> : null}
          </Panel>
        </View>
      ) : null}

      {how}

      {log.length ? (
        <View style={{ gap: 12 }}>
          <Label>Activity</Label>
          <Panel gap={0}>
            {log.map((l, i) => (
              <Pressable key={l.tx} onPress={() => view(`tx/${l.tx}`)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderColor: C.line }}>
                <T style={{ flex: 1, fontSize: 14.5 }}>{LOG_NAME[l.kind]}</T>
                <T style={{ color: C.text3, fontSize: 12.5 }}>
                  {l.amount ? `${l.amount} ETH · ` : ''}
                  {when(l.t)}
                </T>
                <Icon name="external" size={14} color={C.text3} />
              </Pressable>
            ))}
          </Panel>
        </View>
      ) : null}
    </View>
  )
}
