// Screens for wallets off the main phrase and for every wallet's secrets on Android: the "Add" choice (another
// phrase, an imported key, a watched address), the wallet's menu in "Wallets" with "Private key" and "Recovery
// phrase" behind the fingerprint with screenshots blocked, and the line that says a watched wallet cannot send.
// Logic: wallets.ts.
import { useEffect, useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import * as ScreenCapture from 'expo-screen-capture'
import { NETWORK_NAME, NO_PHRASE, hasKeys, normalizePhrase, phraseOf, phraseTypo, type ExportedKey, type KeyExportNet } from '@qwallet/core'
import { addAccount, removeAccount, type AccountRow, type Store } from './wallet'
import { addPhraseAccount, addWatchAccount, importKeyAccount, importPhraseAccount, revealWalletKeys, revealWalletPhrase, type WalletPhrase } from './wallets'
export { hasWallet, walletMeta } from './wallets'
import { Btn, C, Icon, Input, Note, T, type IconName } from './ui'
import { Dim, Muted, Over, Page, Row, Words, errText } from './parts'

/**
 * Screenshots and screen recording are blocked before a secret is typed, read or shown, until its screen closes.
 * An Over is a Modal, a window of its own: Android copies FLAG_SECURE from the app's window to it only when it is
 * created. So the flag goes on first and the secret's Over is opened after it (a new one, never one already open).
 */
const guard = (tag: string) => ({ on: () => ScreenCapture.preventScreenCaptureAsync(tag), off: () => void ScreenCapture.allowScreenCaptureAsync(tag).catch(() => undefined) })
const PHRASE_INPUT = guard('qwallet.phrase-input')
const SECRET = guard('qwallet.secret')

/** Copies a key or a phrase; the clipboard is wiped a minute later. */
const copySecret = (text: string) => Clipboard.setStringAsync(text).then(() => void setTimeout(() => void Clipboard.setStringAsync('').catch(() => undefined), 60_000))

/** The number on a wallet's avatar: its number on its own phrase (an added phrase counts from 1 too). */
export const walletNumber = (a: AccountRow) => (a.phrase ? a.phrase.account : a.index)

/** Under the home actions when the active wallet is watched. */
export function ReadOnlyLine({ s }: { s: Store }) {
  const a = s.accounts?.find((x) => x.index === (s.active ?? 0))
  if (a?.kind !== 'watch') return null
  // a Bitcoin or Zcash address belongs to one mode: mainnet (bc1, t1) or test (tb1, tm)
  const here = !!(s.sol || s.evm || Object.values(s.extra || {}).some((x) => x?.[s.settings.mainnet ? 'main' : 'test']))
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Icon name="eye" size={16} color={C.text3} />
      <T style={{ color: C.text2, fontSize: 13, flex: 1 }}>{here ? 'Watch-only: sending, swapping and connecting to sites are off' : `This is a ${s.settings.mainnet ? 'testnet' : 'mainnet'} address: its balances show when that network is on in settings`}</T>
    </View>
  )
}

type Mode = null | 'menu' | 'phrase' | 'import' | 'watch'
/** "Add wallet" and the pages behind it. */
export function AddWallet({ reload, back }: { reload: () => void; back: () => void }) {
  const [mode, setMode] = useState<Mode>(null)
  const go = (m: Mode) => {
    if (m === 'phrase') return void PHRASE_INPUT.on().catch(() => undefined).then(() => setMode('phrase'))
    PHRASE_INPUT.off()
    setMode(m)
  }
  useEffect(() => PHRASE_INPUT.off, [])
  const done = () => (go(null), reload(), back())
  return (
    <>
      <Btn primary icon="plus" title="Add wallet" onPress={() => go('menu')} />
      {mode ? (
        // the phrase page gets an Over of its own, opened after screenshots are blocked
        <Over key={mode === 'phrase' ? 'secure' : 'plain'} close={() => go(mode === 'menu' ? null : 'menu')}>
          {mode === 'menu' ? <AddMenu close={() => go(null)} pick={go} done={done} /> : mode === 'phrase' ? <ImportPhrase back={() => go('menu')} done={done} /> : mode === 'import' ? <ImportKey back={() => go('menu')} done={done} /> : <WatchAddress back={() => go('menu')} done={done} />}
        </Over>
      ) : null}
    </>
  )
}

function AddMenu({ close, pick, done }: { close: () => void; pick: (m: Mode) => void; done: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fromPhrase = () => {
    setBusy(true)
    addAccount().then(done, (e) => (setError(errText(e)), setBusy(false)))
  }
  const opt = (icon: IconName, t: string, d: string, on: () => void, first?: boolean) => (
    <Row first={first} onPress={busy ? undefined : on}>
      <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: C.raise2, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={18} color={C.text} />
      </View>
      <View style={{ flex: 1 }}>
        <T w="s">{t}</T>
        <Dim>{d}</Dim>
      </View>
      <Icon name="next" size={16} color={C.text3} />
    </Row>
  )
  return (
    <Page title="Add" back={close}>
      <View>
        {opt('plus', busy ? 'Waiting for fingerprint…' : 'New from phrase', 'The next wallet from your main recovery phrase', fromPhrase, true)}
        {opt('words', 'Import phrase', '12 or 24 words from another wallet', () => pick('phrase'))}
        {opt('key', 'Import key', 'A Solana or EVM private key from another wallet', () => pick('import'))}
        {opt('eye', 'Watch-only', 'Any address: balances and history with no key, cannot sign', () => pick('watch'))}
      </View>
      {error ? <Note level="block" text={error} /> : null}
    </Page>
  )
}

function ImportPhrase({ back, done }: { back: () => void; done: () => void }) {
  ScreenCapture.usePreventScreenCapture() // the words are on the screen while they are typed
  const [text, setText] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  // the list word a typo may have been meant as: on this screen only, never in an error
  const [hint, setHint] = useState('')
  const [busy, setBusy] = useState(false)
  const n = normalizePhrase(text).length
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      await importPhraseAccount(text, name)
      setText('')
      done()
    } catch (e) {
      setError(errText(e))
      const t = phraseTypo(normalizePhrase(text))
      setHint(t?.guess ? `Word ${t.n} "${t.word}": did you mean "${t.guess}"?` : '')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Page title="Import phrase" back={back} footer={<Btn primary icon="finger" title={busy ? 'Waiting for fingerprint…' : 'Save with fingerprint'} disabled={busy || !n} onPress={go} />}>
      <Muted>12 or 24 words from another wallet, in order. You can paste them all at once: extra spaces, line breaks and word numbers are removed.</Muted>
      <Input multiline style={{ height: 140, paddingTop: 14, textAlignVertical: 'top', lineHeight: 22 }} placeholder="Words separated by spaces" value={text} onChangeText={(t) => (setText(t), setError(''), setHint(''))} autoComplete="off" importantForAutofill="no" spellCheck={false} />
      <Dim>Words: {n}</Dim>
      <Input placeholder="Name (optional)" value={name} onChangeText={setName} maxLength={32} />
      <Dim>The phrase is kept in secure storage on the phone, apart from the main one, and opens with your fingerprint. The wallet gets every network: Solana, EVM, Bitcoin, Tron, TON and Zcash.</Dim>
      <Note level="warn" text="Your main phrase will not restore this wallet. Keep this phrase separately, ideally on paper." />
      {error ? <Note level="block" text={error} /> : null}
      {error && hint ? <Dim>{hint}</Dim> : null}
    </Page>
  )
}

function ImportKey({ back, done }: { back: () => void; done: () => void }) {
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      await importKeyAccount(key, name)
      setKey('')
      done()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Page title="Import key" back={back} footer={<Btn primary icon="finger" title={busy ? 'Waiting for fingerprint…' : 'Save with fingerprint'} disabled={busy || !key.trim()} onPress={go} />}>
      <Muted>Solana key: base58 from Phantom or Solflare, or an array of 64 numbers (a Solana CLI file). EVM key: 64 characters, with or without 0x.</Muted>
      <Input placeholder="Private key" value={key} onChangeText={setKey} secureTextEntry autoComplete="off" importantForAutofill="no" />
      <Input placeholder="Name (optional)" value={name} onChangeText={setName} maxLength={32} />
      <Dim>The key is kept in secure storage on the phone and opens with your fingerprint. The wallet gets one network: the one the key belongs to.</Dim>
      <Note level="warn" text="Your recovery phrase will not restore this key. Keep the key separately, ideally on paper." />
      {error ? <Note level="block" text={error} /> : null}
    </Page>
  )
}

function WatchAddress({ back, done }: { back: () => void; done: () => void }) {
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const go = () =>
    addWatchAccount(address, name).then(
      () => done(),
      (e) => setError(errText(e))
    )
  return (
    <Page title="Watch-only" back={back} footer={<Btn primary title="Add" disabled={!address.trim()} onPress={go} />}>
      <Muted>A Solana, EVM (0x…), Bitcoin, Tron, TON or Zcash address. The wallet detects the network.</Muted>
      <Input placeholder="Address" value={address} onChangeText={setAddress} />
      <Input placeholder="Name (optional)" value={name} onChangeText={setName} maxLength={32} />
      <Note text="You see balances and history. This wallet cannot send, swap or connect to sites: it has no key." />
      {error ? <Note level="block" text={error} /> : null}
    </Page>
  )
}

/* ---------------- the wallet's menu ---------------- */
type Secret = { kind: 'keys'; keys: ExportedKey[] } | { kind: 'phrase'; phrase: WalletPhrase }

/**
 * The menu under a wallet in "Wallets": rename, hide, "Private key" and "Recovery phrase" (fingerprint, then a
 * warning, then the secret with screenshots blocked), another wallet on an added phrase, and removal for wallets that
 * are not on the main phrase.
 */
export function WalletMenu({ a, rename, hide, reload, close }: { a: AccountRow; rename: () => void; hide: () => void; reload: () => void; close: () => void }) {
  const [busy, setBusy] = useState<'' | 'key' | 'phrase' | 'add' | 'remove'>('')
  const [error, setError] = useState('')
  const [secret, setSecret] = useState<Secret | null>(null)
  const [asking, setAsking] = useState(false)
  useEffect(() => SECRET.off, [])
  const from = phraseOf(a)
  const removable = !!a.phrase || a.kind === 'imported' || a.kind === 'watch'
  const reveal = async (what: 'key' | 'phrase') => {
    setBusy(what)
    setError('')
    try {
      await SECRET.on()
      const next: Secret = what === 'key' ? { kind: 'keys', keys: await revealWalletKeys(a.index) } : { kind: 'phrase', phrase: await revealWalletPhrase(a.index) }
      setSecret(next)
    } catch (e) {
      SECRET.off()
      setError(errText(e))
    } finally {
      setBusy('')
    }
  }
  const hideSecret = () => (setSecret(null), SECRET.off())
  const act = (what: 'add' | 'remove', p: () => Promise<unknown>) => {
    setBusy(what)
    setError('')
    p().then(
      () => (setBusy(''), reload(), close()),
      (e) => (setBusy(''), setError(errText(e)))
    )
  }
  const item = (icon: IconName, title: string, on: (() => void) | undefined, hint?: string, danger?: boolean, first?: boolean) => (
    <Row first={first} onPress={busy ? undefined : on}>
      <Icon name={icon} size={18} color={danger ? C.neg : C.text3} />
      <View style={{ flex: 1, opacity: on ? 1 : 0.55 }}>
        <T w="m" style={danger ? { color: C.neg } : undefined}>
          {title}
        </T>
        {hint ? <Dim>{hint}</Dim> : null}
      </View>
    </Row>
  )
  const keyHint = a.kind === 'imported' ? `${NETWORK_NAME[a.network!] || ''} key` : 'Solana, EVM, Bitcoin, Tron, TON and Zcash'
  const phraseHint = from === 'main' ? `Main phrase, wallet ${a.index + 1} on it` : a.phrase ? `Other phrase, wallet ${a.phrase.account + 1} on it` : NO_PHRASE
  const removeText = a.kind === 'imported' ? 'The key will be erased from the phone. You can only get the wallet back with the saved key.' : a.phrase ? 'The wallet leaves the list. When no wallets are left on this phrase, it is erased from the phone: you can only get them back with the phrase on paper.' : 'The address leaves the list. You can add it again any time.'
  return (
    <View style={{ paddingLeft: 52, paddingBottom: 6 }}>
      {item('pencil', 'Rename', rename, undefined, false, true)}
      {item(a.hidden ? 'eye' : 'eyeOff', a.hidden ? 'Show' : 'Hide', hide)}
      {hasKeys(a) ? item('key', busy === 'key' ? 'Waiting for fingerprint…' : 'Private key', () => void reveal('key'), keyHint) : null}
      {hasKeys(a) ? item('words', busy === 'phrase' ? 'Waiting for fingerprint…' : 'Recovery phrase', from ? () => void reveal('phrase') : undefined, phraseHint) : null}
      {a.phrase ? item('plus', busy === 'add' ? 'Waiting for fingerprint…' : 'New from this phrase', () => act('add', () => addPhraseAccount(a.index)), 'The next wallet from this same phrase') : null}
      {removable && !asking ? item('trash', 'Delete', () => setAsking(true), undefined, true) : null}
      {asking ? (
        <View style={{ gap: 10, paddingVertical: 12, borderTopWidth: 1, borderColor: C.line }}>
          <Note level="warn" text={removeText} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Btn small danger icon="trash" title={busy === 'remove' ? 'Deleting…' : 'Delete'} disabled={!!busy} onPress={() => act('remove', () => removeAccount(a.index))} />
            <Btn small title="Cancel" onPress={() => setAsking(false)} />
          </View>
        </View>
      ) : null}
      {error ? <Note level="block" text={error} /> : null}
      {secret ? (
        <Over close={hideSecret}>
          <SecretView a={a} secret={secret} close={hideSecret} />
        </Over>
      ) : null}
    </View>
  )
}

/* ---------------- keys and phrases on the screen ---------------- */
const KEY_TEXT: Record<KeyExportNet, { title: (testnet?: boolean) => string; hint: (testnet?: boolean) => string; note?: string }> = {
  solana: { title: () => 'Solana', hint: () => 'base58, as in Phantom and Solflare' },
  evm: { title: () => 'Ethereum and EVM networks', hint: () => '0x and 64 characters, as in MetaMask' },
  bitcoin: { title: (t) => (t ? 'Bitcoin Testnet4' : 'Bitcoin'), hint: (t) => `WIF, address ${t ? 'tb1q' : 'bc1q'}…`, note: 'In Electrum, paste it with the p2wpkh: prefix before the key, or it shows a different address' },
  tron: { title: () => 'Tron', hint: () => '64 characters without 0x, as in TronLink' },
  ton: { title: () => 'TON', hint: () => '32 bytes in hex', note: 'Tonkeeper and other TON wallets accept only a phrase' },
  zcash: { title: (t) => (t ? 'Zcash Testnet' : 'Zcash'), hint: (t) => `WIF, transparent address ${t ? 'tm' : 't1'}…` }
}

/** A well that hides its text until it is tapped. */
function Hidden({ children, label }: { children: ReactNode; label: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Pressable onPress={() => setOpen(!open)} style={{ backgroundColor: C.well, borderRadius: 14, borderWidth: 1, borderColor: C.wellLine, padding: 14 }}>
      {open ? (
        children
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Icon name="eyeOff" size={16} color={C.text3} />
          <T style={{ color: C.text3, fontSize: 13.5 }}>{label}</T>
        </View>
      )}
    </Pressable>
  )
}

function CopyLink({ done, title, onPress }: { done: boolean; title: string; onPress: () => void }) {
  return (
    <Pressable hitSlop={12} onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Icon name={done ? 'check' : 'copy'} size={16} color={done ? C.text : C.text} weight={done ? 'bold' : 'regular'} />
      <T w="s" style={{ fontSize: 13.5 }}>
        {done ? 'Copied' : title}
      </T>
    </Pressable>
  )
}

/** The warning first, then the keys or the words, each hidden until tapped. Screenshots are off the whole time. */
function SecretView({ a, secret, close }: { a: AccountRow; secret: Secret; close: () => void }) {
  ScreenCapture.usePreventScreenCapture()
  const [step, setStep] = useState<'warn' | 'show'>('warn')
  const [copied, setCopied] = useState('')
  const copy = (id: string, text: string) => void copySecret(text).then(() => setCopied(id))
  const keys = secret.kind === 'keys'
  if (step === 'warn')
    return (
      <Page title={keys ? 'Private key' : 'Recovery phrase'} back={close} footer={<><Btn primary icon="eye" title="Show" onPress={() => setStep('show')} /><Btn title="Cancel" onPress={close} /></>}>
        <View style={{ alignItems: 'center', paddingTop: 24, paddingBottom: 4 }}>
          <Icon name="alert" size={44} color={C.warn} />
        </View>
        <T w="s" style={{ fontSize: 19, lineHeight: 26, textAlign: 'center' }}>
          {keys ? 'Anyone with this key can take all the money. Never show it to anyone or enter it on websites' : 'Anyone with this phrase can take all the money. Never show it to anyone or enter it on websites'}
        </T>
        <Dim style={{ textAlign: 'center' }}>Screenshots and screen recording are blocked here. Make sure no one can see your screen.</Dim>
      </Page>
    )
  const clip = copied ? <Dim>The clipboard clears in a minute. Do not paste the {keys ? 'key' : 'phrase'} into messengers, email or cloud notes.</Dim> : null
  if (secret.kind === 'phrase') {
    const p = secret.phrase
    const n = p.account + 1
    return (
      <Page title={`Phrase: ${a.name}`} back={close} footer={<Btn title="Hide" onPress={close} />}>
        <Muted>
          {p.main ? 'The main wallet phrase.' : 'Another phrase, added apart from the main one.'} "{a.name}" is wallet {n} on it.{n > 1 ? ` In another app, add wallets on this phrase up to number ${n}.` : ''}
        </Muted>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Dim>{p.words.length} words</Dim>
          <CopyLink done={!!copied} title="Copy phrase" onPress={() => copy('phrase', p.words.join(' '))} />
        </View>
        <Hidden label="Tap to show the words">
          <Words list={p.words} />
        </Hidden>
        {clip}
      </Page>
    )
  }
  const list = secret.keys
  return (
    <Page title={`Key: ${a.name}`} back={close} footer={<Btn title="Hide" onPress={close} />}>
      {a.kind === 'imported' ? <Muted>Imported {NETWORK_NAME[a.network!] || ''} key: this wallet has no other networks.</Muted> : <Muted>One wallet, a separate key for each network. In another wallet, paste the key for its network.</Muted>}
      {list.map((k, i) => {
        const t = KEY_TEXT[k.network]
        return (
          <View key={k.network} style={[{ gap: 8 }, i > 0 && { borderTopWidth: 1, borderColor: C.line, paddingTop: 14 }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <T w="s">{t.title(k.testnet)}</T>
                <Dim>{t.hint(k.testnet)}</Dim>
              </View>
              <CopyLink done={copied === k.network} title="Copy" onPress={() => copy(k.network, k.key)} />
            </View>
            <Hidden label="Tap to show the key">
              <T style={{ fontSize: 13.5, lineHeight: 20, fontFamily: 'monospace' }}>{k.key}</T>
            </Hidden>
            {t.note ? <Dim>{t.note}</Dim> : null}
          </View>
        )
      })}
      {list.some((k) => k.testnet) ? <Dim>Testnets are on now: these Bitcoin and Zcash keys are for them. Mainnet keys show when mainnet is on.</Dim> : null}
      {clip}
    </Page>
  )
}
